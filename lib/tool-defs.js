import { formatApprovalMaterial, formatBlockReport, formatCheckResults } from './format.js'
import { RECORD_STATUS } from './records.js'
import { BLOCK_CONDITION_VALUES, REPORT_STATUSES } from './report-rules.js'
import { FLOW, readSkill } from './skills.js'

/** 模型看到的工具名：只在这里定义一次。 */
export const TOOL_START = 'manager_start'
export const TOOL_PLAN = 'manager_plan'
export const TOOL_RUN = 'manager_run'
export const TOOL_VERIFY = 'manager_verify'
export const TOOL_BLOCK = 'manager_block'
export const TOOL_ACCEPT = 'manager_accept'
export const TOOL_FLOW_SKILL = 'manager_flow_skill'

/** 七个工具的结果形状一致：一句给人看的话。 */
const TEXT_OUTPUT = {
  schema: {
    type: 'object',
    properties: {
      ok: { type: 'boolean' },
      text: { type: 'string' },
    },
    required: ['ok', 'text'],
    additionalProperties: false,
  },
  render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
}

/**
 * 未武装的会话里，七个工具一律拒绝；这是模型看到的契约文案。
 *
 * 三句话各有用途：说清怎么武装（先跑 /manager）、点名这个工作区已有的项目（好让用户直接跑）、
 * 说明面板不受这条限制（免得它以为整个插件都不可用而放弃）。
 */
export function unarmedText(commandName, projects = []) {
  return [
    `插件工具只能在武装过的会话里用：先在本会话运行 /${commandName}（看状态、doctor 或建项目都算武装），之后本会话的工具才放行。`,
    projects.length > 0 ? `这个工作区已有项目：${projects.join('、')}。` : '这个工作区还没有项目。',
    '面板与侧栏是用户主动打开的界面，不受这条限制。',
  ].join('\n')
}

/**
 * 「待通知」的回带小节：面板 / 命令的裁决成功时没找到会话，先记了下来。
 * 模型看不到那只「会话」，所以由下一次工具调用的结果开头把它带回并清掉。
 */
const PENDING_NOTICE_TITLE = '这期间用户直接做了裁决（当时没找到会话，先记成「待通知」），请接着做：'

function pendingNoticeLead(notices) {
  if (!Array.isArray(notices) || notices.length === 0) return ''
  return `${PENDING_NOTICE_TITLE}\n${notices.map((notice) => `- ${notice}`).join('\n')}\n\n`
}

/**
 * 工具注册的适配器：先过武装闸门，再解析会话工作区 → 交给状态机 → 失败就抛错。
 * 抛错而不是返回 ok:false，是为了让护栏落在工具返回值上：模型看到的是一次失败。
 */
function registerTool(
  ctx,
  stateFor,
  { name, description, parameters, run, arming, commandName, listProjects, takePendingNotices },
) {
  ctx.effect(
    () =>
      ctx.tools.register({
        name,
        description,
        parameters,
        output: TEXT_OUTPUT,
        async execute(args, exec) {
          // 武装闸门在一切之前：没跑过 /manager 的会话（含 spawn 出来的子会话）连只读查询都不放行。
          if (!arming.isArmed(exec?.agent)) {
            let projects = []
            try {
              projects = (await listProjects(exec?.agent)) ?? []
            } catch {
              // 读不出项目名不该把「先跑 /manager」这句话也一起弄丢。
              projects = []
            }
            throw new Error(unarmedText(commandName, projects))
          }

          const state = await stateFor(exec.agent)
          const result = await run(args, state, exec)
          if (!result.ok) throw new Error(result.problem)

          // 裁决通知没能排进会话时留下的「待通知」：由这次结果的**开头**带回并清掉。
          return { ok: true, text: `${await pendingLead(exec?.agent, takePendingNotices)}${result.text}` }
        },
      }),
    `project_manager: ${name} tool`,
  )
}

/** 取「待通知」并格式化成结果开头的一节；读不出来就当没有，不能把工具本身弄失败。 */
async function pendingLead(agent, takePendingNotices) {
  if (typeof takePendingNotices !== 'function') return ''
  try {
    return pendingNoticeLead(await takePendingNotices(agent))
  } catch {
    return ''
  }
}
export function registerTools({ ctx, stateFor, deps }) {
  const {
    commandName,
    evidenceTypes,
    arming,
    listProjects = async () => [],
    takePendingNotices = async () => [],
  } = deps

  if (typeof arming?.isArmed !== 'function') {
    // 少接武装就不该把工具注册出去：那会让「没跑 /manager 也能用」重新成立。
    throw new Error('registerTools 需要会话武装：工具在未武装的会话里必须被拒')
  }

  const register = (spec) =>
    registerTool(ctx, stateFor, {
      arming,
      commandName,
      listProjects,
      takePendingNotices,
      ...spec,
    })

  register({
    name: TOOL_START,
    description:
      '启动一个项目：写下它的目标与逐条验收标准。状态落在会话工作区的 .scratch/ 下。项目名同时用作目录名，重名会被拒绝。调它之前先用提问框（ask_user_question）把目标和验收标准问清楚：第一轮问「哪些算做完」（可多选），再逐条问「怎么核对」（跑命令 / 查产物 / 你亲眼判断）；推荐项排第一并标「推荐」，允许自定义答案，判断型标准直接在选项里表达；这个环境没有选择框就列成编号清单。每条命令 / 产物检查必须同时写 proves「证明了什么」与 notProves「没证明什么」：proves 只写这次检查实际能观察到的事实（跑了什么、退出码与输出断言说明了什么、哪个产物含什么），不是把验收标准换个说法；notProves 写清它覆盖不到的行为或范围。判断型只写 lookFor「请你看什么」：用户应亲眼看什么，不要假装有机械证明。声明要连同检查一起先摊给用户看，由用户批准时拍板；插件只校验必填、单行、最多 300 字这些结构，不评语义好坏，也不会替你补写声明。示例：check: { kind: "command", command: "node test/run.js", expectExit: 0, output: "pass", proves: "node test/run.js 退出码 0 且输出匹配 pass，说明这些用例跑过", notProves: "没验证界面交互与视觉" }；判断型：check: { kind: "judgement", lookFor: "打开面板确认声明原文完整可见" }。可选的 verify 是项目级整体核对：同样是一个检查对象（command + proves + notProves 两项声明，不占 AC 编号），随计划批准一起生效，收尾时由插件自己跑；声明也要先摊给用户看，不能只给一条裸命令。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '项目名，同时用作 .scratch/ 下的目录名' },
        goal: { type: 'string', description: '这个项目要达到什么，一段话' },
        acceptance: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: '这条验收标准说什么' },
              check: {
                type: 'object',
                properties: {
                  kind: {
                    type: 'string',
                    enum: ['command', 'artifact', 'judgement'],
                    description: '命令检查、产物检查，或只能由人判断',
                  },
                  command: { type: 'string', description: 'kind=command：要执行的命令' },
                  expectExit: {
                    type: 'integer',
                    description: 'kind=command：期望的退出码，省略为 0',
                  },
                  output: { type: 'string', description: 'kind=command：可选的输出正则' },
                  allowEmptyOutput: {
                    type: 'boolean',
                    description:
                      'kind=command 且这条命令本来就不输出东西时，显式声明；没给输出正则又没声明，启动会被拒',
                  },
                  path: { type: 'string', description: 'kind=artifact：要检查的文件' },
                  match: { type: 'string', description: 'kind=artifact：可选的内容正则' },
                  proves: {
                    type: 'string',
                    description:
                      'kind=command/artifact 必填：证明了什么 —— 只写这次检查实际能观察到的可复核事实（例如「node test/run.js 退出码 0 且输出匹配 pass 12，说明这 12 条用例跑过」），不要把整条验收标准换个说法',
                  },
                  notProves: {
                    type: 'string',
                    description:
                      'kind=command/artifact 必填：没证明什么 —— 写清这次检查覆盖不到的行为或范围（例如「没验证浏览器里的交互与视觉」）',
                  },
                  lookFor: {
                    type: 'string',
                    description:
                      'kind=judgement 必填：请你看什么 —— 用户应亲眼看什么来判断（例如「打开面板确认声明原文完整可见」）；不接受 proves / notProves',
                  },
                },
                required: ['kind'],
                additionalProperties: false,
              },
            },
            required: ['text', 'check'],
            additionalProperties: false,
          },
          description:
            '逐条可核对的验收标准：每条都要说明怎么核对 —— 一条命令、一条产物断言，或者标成判断型；命令 / 产物检查必须带 proves 与 notProves 两项声明，判断型必须只带 lookFor',
        },
        verify: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: ['command'],
              description: '只能是命令检查（可省略，默认就是 command）',
            },
            command: {
              type: 'string',
              description:
                '项目级整体核对要跑的命令；退出码 0 才算通过，不通过整次收尾验收不算数',
            },
            proves: {
              type: 'string',
              description:
                '必填：证明了什么 —— 这条整体核对实际能观察到的事实（例如「node test/run.js 退出码 0 且输出匹配 pass 12，说明全量用例跑过」）',
            },
            notProves: {
              type: 'string',
              description:
                '必填：没证明什么 —— 写清这条整体核对覆盖不到的行为或范围',
            },
          },
          required: ['command', 'proves', 'notProves'],
          additionalProperties: false,
          description:
            '可选：项目级整体核对，与普通命令检查同形（命令 + 「证明了什么」「没证明什么」两项声明，不占 AC 编号）。随计划批准一起生效；改了命令或任一声明就要重新批准计划；收尾验收时由插件自己跑，不通过就不算数。不收纯命令字符串。',
        },
        protectedFiles: {
          type: 'array',
          items: { type: 'string' },
          description:
            '可选：验收依据文件（测试、脚本、样例数据）。批准时记下它们的指纹，之后任何部分都不许改 —— 谁改了，验收直接停下',
        },
      },
      required: ['name', 'goal', 'acceptance'],
      additionalProperties: false,
    },
    async run(args, state) {
      const result = state.startProject(args)
      if (!result.ok) return result

      return {
        ok: true,
        text: `项目「${result.slug}」已创建，目标与验收标准写在 .scratch/${result.slug}/ 下。${
          args?.verify
            ? `收尾验收会由插件自己跑整体核对「${args.verify.command}」，按你写明的两项声明报告结果。`
            : '没配核对命令：收尾验收只能看文字证据。'
        }`,
      }
    },
  })

  register({
    name: TOOL_PLAN,
    description:
      '提交项目计划：每个部分声明它依赖哪些部分、会改哪些文件、用什么证据说明自己做完了，以及对应哪几条验收标准。依赖成环、两个部分改同一批文件却没有先后关系、有验收标准没被任何部分覆盖，都会被拒绝。',
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', description: '项目名；当前只有一个项目时可以省略' },
        parts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '部分编号，形如 P1；省略则按顺序生成' },
              title: { type: 'string', description: '这部分要做什么' },
              dependsOn: {
                type: 'array',
                items: { type: 'string' },
                description: '必须先完成的部分编号',
              },
              files: {
                type: 'array',
                items: { type: 'string' },
                description: '这部分会改动的文件或目录',
              },
              evidence: {
                type: 'string',
                enum: evidenceTypes,
                description: '这部分靠什么证据说明完成',
              },
              covers: {
                type: 'array',
                items: { type: 'string' },
                description: '这部分对应哪几条验收标准（编号，如 AC-1）：每条标准都得有部分管',
              },
              origin: {
                type: 'string',
                description:
                  '可选：这个部分来自 .scratch/<项目名>/issues/ 下的哪份文件（文件名去掉 .md 与编号后缀），必须真的存在',
              },
            },
            required: ['title', 'files', 'evidence', 'covers'],
            additionalProperties: false,
          },
        },
      },
      required: ['parts'],
      additionalProperties: false,
    },
    async run(args, state) {
      const result = state.submitPlan(args)
      if (!result.ok) return result

      const loaded = state.status(args?.project)
      const material = loaded.ok
        ? formatApprovalMaterial(loaded.project.acceptance, {
            title: '提交后要请用户批准的是这些检查及其声明：',
            verify: loaded.project.verify,
          })
        : ''
      return {
        ok: true,
        text: `计划已记录，共 ${result.count} 个部分。先把下面的检查与声明摊给用户看，等用户 /${commandName} approve 或在面板里批准。${material ? `\n\n${material}` : ''}`,
      }
    },
  })

  register({
    name: TOOL_RUN,
    description:
      '派分可以开工的部分：互不依赖、文件集不相交的部分会同时在独立上下文的子对话里跑（上限由配置与平台剩余名额决定），其余则一次一个。子对话失败或回报不合规时记为可重试，不会让项目崩掉。',
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', description: '项目名；当前只有一个项目时可以省略' },
      },
      additionalProperties: false,
    },
    async run(args, state, exec) {
      const result = await state.dispatchAll({ project: args?.project, signal: exec.signal })
      if (!result.ok) {
        return {
          ok: false,
          problem: result.retryable ? `${result.problem}（可重试）` : result.problem,
        }
      }

      const lines = result.results.map((one) => {
        if (!one.ok) return `部分 ${one.part?.id ?? '未知'}：${one.problem}`
        const stray =
          one.stray?.length > 0
            ? `\n  注意：改到了声明之外的文件 —— ${one.stray.join('、')}`
            : one.strayUnchecked
              ? '\n  注意：越界改动没查成（不是 git 仓库，或 git 跑不起来）—— 那是「没查」，不是「没越界」'
              : ''
        return `部分 ${one.part.id}「${one.part.title}」第 ${one.attempt} 次回报：${one.report.status}。${one.report.summary}${stray}`
      })

      const head =
        result.count > 1
          ? `同时派了 ${result.count} 个部分（上限 ${result.limit}）：`
          : `派了 1 个部分：`

      return { ok: true, text: `${head}\n${lines.join('\n')}` }
    },
  })

  register({
    name: TOOL_VERIFY,
    description:
      '验收一个部分：插件执行这部分覆盖的每条验收标准上的检查，按执行结果给出结论 —— 有检查没过就打回（附带未通过明细与输出），全过但涉及判断型标准就进「待你确认」，否则算通过。结论由插件算，模型不能指定 pass 或 fail。',
    parameters: {
      type: 'object',
      properties: {
        part: { type: 'string', description: '部分编号，形如 P1' },
        reason: { type: 'string', description: '可选：一句话备注，会写进验收记录' },
        project: { type: 'string', description: '项目名；当前只有一个项目时可以省略' },
      },
      required: ['part'],
      additionalProperties: false,
    },
    async run(args, state) {
      const result = state.verifyPart(args)
      if (!result.ok) return result

      if (result.blocked) {
        const report = state.blockReport({ project: args?.project })
        const text = report.ok
          ? formatBlockReport(report.blocked)
          : `部分 ${result.part.id} 已判定阻塞。`
        // 判定阻塞也是「这次没过」：把这一轮每条结果与当时声明一起摊给用户看。
        const material = formatCheckResults(result.checks ?? [])
        return {
          ok: true,
          text: `连续两次因同一原因失败，判定阻塞。\n\n${text}${
            material ? `\n\n这次没通过的检查与当时声明：\n${material}` : ''
          }`,
        }
      }

      const frozen = result.snapshot
      const note =
        frozen === undefined
          ? ''
          : frozen.ok
            ? '已打 git 快照。'
            : `快照没打上（${frozen.problem}），不影响验收。`

      // 结果不能只有一句结论：每条 AC 的过没过、当时的声明快照与原始明细一起交出来。
      // 通过 / 不通过 / 判断型三种说法由 checkResultView 统一生成。
      const material = formatCheckResults(result.checks ?? [])
      return {
        ok: true,
        text:
          (result.verdict === RECORD_STATUS.accepted
            ? `部分 ${result.part.id} 验收通过。`
            : result.verdict === RECORD_STATUS.needsUserVerification
              ? `部分 ${result.part.id} 检查全过，等你确认：${(result.judgements ?? []).join('、')}。用 /${commandName} confirm 点头，或 /${commandName} decline [理由] 打回。`
              : `部分 ${result.part.id} 验收不通过（${(result.failures ?? []).join('、')}），已回到可派分。`) +
          (material ? `\n\n这次验收的每条结果与当时声明：\n${material}` : '') +
          note,
      }
    },
  })

  register({
    name: TOOL_BLOCK,
    description:
      '请求阻塞，或查看当前的阻塞报告。只有三种情形可以阻塞：缺少只有用户能提供的东西、需要改动验收标准本身、同一部分连续两次同样的验收失败（后者由插件自己数，不由你声称）。不给 condition 时返回当前阻塞报告。',
    parameters: {
      type: 'object',
      properties: {
        part: { type: 'string', description: '部分编号，形如 P1；不给 condition 时忽略' },
        condition: {
          type: 'string',
          enum: [...BLOCK_CONDITION_VALUES],
          description: '阻塞属于哪一种情形',
        },
        detail: { type: 'string', description: '缺什么、或者为什么现有验收标准做不到' },
        project: { type: 'string', description: '项目名；当前只有一个项目时可以省略' },
      },
      additionalProperties: false,
    },
    async run(args, state) {
      if (!args?.condition) {
        const report = state.blockReport({ project: args?.project })
        if (!report.ok) {
          // 「没有阻塞」是个正常的查询结果，不该当成错误抛给模型。
          if (report.problem?.includes('没有部分处于阻塞')) {
            return { ok: true, text: '当前没有部分处于阻塞。' }
          }
          return report
        }
        return { ok: true, text: formatBlockReport(report.blocked) }
      }

      const result = state.requestBlock(args)
      if (!result.ok) return result

      return { ok: true, text: `部分 ${result.part.id} 已记为阻塞；把需要用户做的事摊清楚再停。` }
    },
  })

  register({
    name: TOOL_ACCEPT,
    description:
      '收尾验收：所有部分都验收通过后，真的跑一遍项目的验收标准，然后把结果记下来等用户确认。没有跑过不要调用 —— 这是全项目唯一一次整体验证。',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: '逐条验收标准的结论，一句话' },
        evidence: {
          type: 'array',
          items: { type: 'string' },
          description: '真的跑验收标准之后的输出：命令、产物、观察到的结果',
        },
        project: { type: 'string', description: '项目名；当前只有一个项目时可以省略' },
      },
      required: ['summary', 'evidence'],
      additionalProperties: false,
    },
    async run(args, state) {
      const result = state.acceptRun(args)
      if (!result.ok) return result
      return {
        ok: true,
        text: `收尾验收已记录（第 ${result.attempt} 轮）。现在停下来等用户 /${commandName} accept 确认。`,
      }
    },
  })

  register({
    name: TOOL_FLOW_SKILL,
    description:
      '取建项目流程里某个技能的正文。本机装了就取本机那份，没装就取插件自带的那份。当技能本身不能被模型调用时用它。',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          enum: FLOW.map((skill) => skill.name),
          description: '技能名',
        },
      },
      required: ['name'],
      additionalProperties: false,
    },
    async run(args) {
      const name = String(args?.name ?? '')
      const body = readSkill(name)
      if (body === null) {
        return { ok: false, problem: `找不到技能「${name}」的正文（本机和包里都没有）` }
      }
      return { ok: true, text: body }
    },
  })

}
