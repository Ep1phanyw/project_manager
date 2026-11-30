/**
 * dsh-project-manager-plugin — 项目编排插件的宿主半侧入口。
 *
 * 这里只做三件事：注册命令与工具、写它们的 schema、把会话接到状态机上。
 * 跟 DSH 打交道的平台适配器全在 `lib/host.js`；状态机在 `lib/project-state.js`。
 */

import { join } from 'node:path'

import { formatStatus, formatBlockReport } from './lib/format.js'
import {
  bootstrap,
  childRunner,
  originChecker,
  readWorkspaceFile,
  registerFlowSkills,
  registerPanelRoutes,
  shadowedSkills,
  snapshotter,
  writeProjectLog,
} from './lib/host.js'
import { createProjectState } from './lib/project-state.js'
import { createFsStore } from './lib/store.js'
import { registerTools } from './lib/tool-defs.js'

import { readEvidenceTypes, readParallelLimit, readPreRun, readSnapshotMode } from './lib/config.js'
import { describeCapabilities, detectCapabilities, subagentsOf } from './lib/capabilities.js'
import { createFingerprinter } from './lib/fingerprint.js'
import { FLOW, flowSkillRegistrations, readSkill } from './lib/skills.js'
import { strayChanges } from './lib/git.js'
import { runCommandCapture } from './lib/exec.js'
import { detectDshVersion, detectExpectedRange, formatDoctorReport } from './lib/doctor.js'
import { workspaceContext } from './lib/workspace.js'

export const name = 'dsh-project-manager-plugin'

/**
 * 只有三项是硬依赖：少了它们，插件连存在意义都没有，缺了就不该加载。
 * 子对话能力是软依赖 —— 不进 inject，运行时探测：缺了还能规划、看状态。
 */
export const inject = ['commands', 'tools', 'workingDirectory']

const TOOL_START = 'manager_start'
const TOOL_PLAN = 'manager_plan'
const TOOL_RUN = 'manager_run'
const TOOL_VERIFY = 'manager_verify'
const TOOL_BLOCK = 'manager_block'
const TOOL_ACCEPT = 'manager_accept'
const TOOL_FLOW_SKILL = 'manager_flow_skill'
const COMMAND_NAME = 'manager'
const STATUS_KEYWORD = 'status'
const APPROVE_KEYWORD = 'approve'
const REJECT_KEYWORD = 'reject'
const CONFIRM_KEYWORD = 'confirm'
const ACCEPT_KEYWORD = 'accept'
const DOCTOR_KEYWORD = 'doctor'
const ABANDON_KEYWORD = 'abandon'
const CRITERIA_KEYWORD = 'criteria'
const DECLINE_KEYWORD = 'decline'
const RESOLVE_KEYWORD = 'resolve'
const MIGRATE_KEYWORD = 'migrate'
const CONTRACT_KEYWORD = 'contract'
const APPROVE_CRITERIA_KEYWORD = 'approve-criteria'


/** 两个工具的结果形状一致：一句给人看的话。 */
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

export function apply(ctx, config) {
  // 版本跨度放宽之后，先确认这个 DSH 版本给的能力还在：
  // 少一个就如实不动，而不是抛一身栈给用户。
  if (typeof ctx.commands?.register !== 'function' || typeof ctx.tools?.register !== 'function') {
    return
  }

  const snapshotMode = readSnapshotMode(config)
  const evidenceTypes = readEvidenceTypes(config)

  registerFlowSkills(ctx)
  registerPanelRoutes(ctx, stateAt)

  /** 把「这个版本到底给了什么」摊开 —— 坏在哪个接口上一眼看得到。 */
  async function doctorReport(ctxRef, agent) {
    const workspace = await ctxRef.workingDirectory.ensure(agent)
    const git = runCommandCapture('git --version', { cwd: workspace })
    const registrations = flowSkillRegistrations()
    const skills = ctxRef.get?.('skills')

    const detected = detectDshVersion()

    // 四项核心能力先按纯函数算：在不在、缺了会怎样。
    const available = detectCapabilities(ctxRef)

    return formatDoctorReport({
      version: detected.version,
      versionSource: detected.source,
      expected: detectExpectedRange(),
      workspace,
      projects: createFsStore(join(workspace, '.scratch')).listProjects(),
      capabilities: [
        ...describeCapabilities(available).map((item) => ({
          name: item.name,
          ok: item.present,
          note: item.consequence,
        })),
        {
          name: 'sessionController.prompt',
          ok: typeof ctxRef.get?.('sessionController')?.prompt === 'function',
          note: '自动把流程排进会话要用',
        },
        {
          name: 'skills.register',
          ok: typeof skills?.register === 'function',
          note: '随包分发技能要用',
        },
        {
          name: 'skills.list',
          ok: typeof skills?.list === 'function',
          note: '检测技能被本机盖住要用',
        },
      ],
      config: { snapshot: snapshotMode, evidenceTypes },
      git: { ok: git.ok, note: git.ok ? git.output.split(/\r?\n/)[0] : git.output || '跑不起来' },
      skills: {
        original: FLOW.map((skill) => skill.name).filter((name) =>
          registrations.some((item) => item.name === name),
        ),
        alias: FLOW.map((skill) => skill.alias).filter((name) =>
          registrations.some((item) => item.name === name),
        ),
        shadowed: await shadowedSkills(ctxRef),
      },
    })
  }

  /** 每次调用都按它所在会话的工作区解析状态目录，状态天然跟随会话。 */
  async function stateFor(agent) {
    const workspace = await ctx.workingDirectory.ensure(agent)
    return stateAt(workspace, agent)
  }

  /**
   * 按**显式工作区路径**装配状态机：会话只是「工作区从哪来」的一种来源。
   * 面板与将来的本地路由按用户选中的工作区读写状态，走的是这里。
   * 没有会话上下文时 `agent` 传 null —— 只读与批准类操作不需要它，
   * 需要派分的能力会在子对话那一层明说「没有会话上下文」。
   */
  function stateAt(workspace, agent = null) {
    const runInWorkspace = (command) => runCommandCapture(command, { cwd: workspace })

    return createProjectState({
      store: createFsStore(join(workspace, '.scratch')),
      commandName: COMMAND_NAME,
      runChild: childRunner(ctx, agent, workspace),
      hasOrigin: originChecker(workspace),
      contextFiles: () => workspaceContext(workspace),
      snapshot: snapshotMode === 'off' ? null : snapshotter(workspace, snapshotMode),
      evidenceTypes,
      strayCheck: (part) => strayChanges(workspace, part.files),
      // 项目级整体检查与逐条检查跑的是同一条受控通道。
      runVerify: runInWorkspace,
      runCommand: runInWorkspace,
      readFile: (path) => readWorkspaceFile(workspace, path),
      fileHash: createFingerprinter(workspace),
      writeLog: (slug, name, text) => writeProjectLog(workspace, slug, name, text),
      preRun: readPreRun(config),
      maxParallel: readParallelLimit(config),
      capacity: () => {
        // 没有会话上下文时问不到并发上限：按「不知道」处理，不猜一个数。
        if (!agent) return null
        try {
          return subagentsOf(ctx)?.capacityOf?.(agent) ?? null
        } catch {
          return null
        }
      },
    })
  }

  registerTools({
    ctx,
    stateFor,
    deps: {
      registerTool,
      textOutput: TEXT_OUTPUT,
      commandName: COMMAND_NAME,
      evidenceTypes,
      tools: {
        TOOL_START,
        TOOL_PLAN,
        TOOL_RUN,
        TOOL_VERIFY,
        TOOL_BLOCK,
        TOOL_ACCEPT,
        TOOL_FLOW_SKILL,
      },
    },
  })
  ctx.effect(
    () =>
      ctx.commands.register({
        name: COMMAND_NAME,
        description:
          '项目状态、计划与审批：/manager（或 status）看状态，/manager approve 批准计划，/manager reject [理由] 驳回，/manager confirm [说明] 确认等你点头的部分，/manager decline [理由] 打回，/manager resolve [说明] 解除阻塞，/manager accept 确认收尾验收，/manager abandon [理由] 放弃项目，/manager criteria 重开验收标准，/manager migrate 迁移旧格式项目，/manager contract 重新钉契约指纹，/manager approve-criteria [AC-n] 单独批准改了检查的标准，/manager doctor 自检，/manager <项目名> 指定项目',
        input: { hint: '[status | approve | reject [理由] | confirm [说明] | decline [理由] | resolve [说明] | accept [说明] | abandon [理由] | criteria | migrate | contract | approve-criteria [AC-n] | doctor | 项目名]' },
        async handler(invocation) {
          const raw = invocation.rawInput.trim()
          const [keyword, ...rest] = raw.split(/\s+/)

          // 自检要在「没有项目」时也能跑，所以放在解析项目之前。
          if (keyword === DOCTOR_KEYWORD) {
            const report = await doctorReport(ctx, invocation.agent)

            // 收尾少一层的时候要说一声：没配整体检查，收尾只能看逐条标准的结果。
            let hint = ''
            try {
              const status = (await stateFor(invocation.agent)).status()
              if (status.ok && !status.project.verify) {
                hint = '\n\n收尾少一层：这个项目没配整体检查，收尾验收只能看逐条标准的结果。'
              }
            } catch {
              hint = ''
            }

            return { kind: 'success', text: report + hint }
          }

          const state = await stateFor(invocation.agent)

          // 多个项目时用 @项目名 指定；不写就按「只有一个项目」处理。
          const targeted = rest[0]?.startsWith('@') ? rest[0].slice(1) : undefined
          const args = (targeted === undefined ? rest : rest.slice(1)).join(' ')

          if (keyword === APPROVE_KEYWORD) {
            const result = state.approvePlan({ by: 'user', project: targeted ?? (args || undefined) })
            if (!result.ok) return { kind: 'error', text: result.problem }

            const warn =
              result.preRunGreen?.length > 0
                ? `\n\n注意：这些检查在开工前就已经通过，可能没在测你要做的事：${result.preRunGreen.join('、')}`
                : ''

            return { kind: 'success', text: `计划已批准，可以开始派分部分了。${warn}` }
          }

          if (keyword === REJECT_KEYWORD) {
            const result = state.rejectPlan({ by: 'user', project: targeted, reason: args })
            if (!result.ok) return { kind: 'error', text: result.problem }
            return { kind: 'success', text: '计划已驳回，回到规划阶段，可以重新提交。' }
          }

          if (keyword === CONFIRM_KEYWORD) {
            const result = state.confirmPart({ by: 'user', project: targeted, reason: args })
            if (!result.ok) return { kind: 'error', text: result.problem }
            return { kind: 'success', text: `部分 ${result.part.id} 已确认，循环可以继续了。` }
          }

          if (keyword === ABANDON_KEYWORD) {
            const result = state.abandonProject({ by: 'user', project: targeted, reason: args })
            if (!result.ok) return { kind: 'error', text: result.problem }
            return {
              kind: 'success',
              text: '项目已标记为放弃。状态文件留着当存档；要接着做请用别的名字重新 manager_start。',
            }
          }

          if (keyword === CRITERIA_KEYWORD) {
            const result = state.reopenCriteria({ by: 'user', project: targeted })
            if (!result.ok) return { kind: 'error', text: result.problem }
            return {
              kind: 'success',
              text: `已按当前的 acceptance.md 重新读入 ${result.count} 条验收标准，退回待批准 —— 用 /${COMMAND_NAME} approve 重新批准。`,
            }
          }

          if (keyword === MIGRATE_KEYWORD) {
            const result = state.migrateProject({ by: 'user', project: targeted })
            if (!result.ok) return { kind: 'error', text: result.problem }
            return {
              kind: 'success',
              text: result.approved
                ? `已迁移格式（备份在 ${result.backup}）：${result.count} 条旧标准迁成判断型，原来的批准保留了下来，覆盖已自动分配到 ${result.parts} 个部分 —— 看一眼 plan.md，不对就改计划重新批准。`
                : `已迁移格式（备份在 ${result.backup}）：${result.count} 条旧标准迁成判断型。旧计划没有覆盖关系，请重新提交一份带覆盖的计划再批准。`,
            }
          }

          if (keyword === APPROVE_CRITERIA_KEYWORD) {
            const ids = args.split(/\s+/).filter(Boolean)
            const result = state.approveCriteria({ by: 'user', project: targeted, ids })
            if (!result.ok) return { kind: 'error', text: result.problem }
            return {
              kind: 'success',
              text: `已批准这些标准的检查：${result.ids.join('、')}。覆盖它们、按旧检查验过的部分标成了「需重验」，可以重新派分。`,
            }
          }

          if (keyword === CONTRACT_KEYWORD) {
            const result = state.reopenContract({ by: 'user', project: targeted })
            if (!result.ok) return { kind: 'error', text: result.problem }
            return {
              kind: 'success',
              text: `契约文件已重新钉指纹（${result.count} 个），退回待批准 —— 用 /${COMMAND_NAME} approve 确认之后才能继续。`,
            }
          }

          if (keyword === ACCEPT_KEYWORD) {
            const result = state.acceptProject({ by: 'user', project: targeted, reason: args })
            if (!result.ok) return { kind: 'error', text: result.problem }
            return { kind: 'success', text: '收尾验收已确认 —— 项目完成。' }
          }

          if (keyword === DECLINE_KEYWORD) {
            // 打回到「部分」还是「收尾验收」，由状态机的裁决决定：命令只转发，不重写回退。
            const loaded = state.status(targeted)
            const decision = loaded.ok ? loaded.project.decision : null
            const no = decision?.actions?.no ?? null
            if (!no) {
              // 状态坏了（例如多个部分同时待确认）时没有动作可用：
              // 把宿主那句原话交回去，别吞成「没有等你打回的东西」。
              return {
                kind: 'error',
                text: loaded.ok
                  ? decision?.problem || '现在没有等你打回的东西。'
                  : loaded.problem,
              }
            }

            const result = state[no.action]({ by: 'user', project: targeted, reason: args })
            if (!result.ok) return { kind: 'error', text: result.problem }

            return {
              kind: 'success',
              text:
                no.action === 'declineAcceptance'
                  ? '收尾验收已打回，改完再跑一遍验收标准。'
                  : `部分 ${result.part.id} 已打回，会重新派分。`,
            }
          }

          if (keyword === RESOLVE_KEYWORD) {
            const result = state.resolvePart({ by: 'user', project: targeted, reason: args })
            if (!result.ok) return { kind: 'error', text: result.problem }
            return { kind: 'success', text: `部分 ${result.part.id} 已解除，可以重新派分。` }
          }

          // 项目名可能带空格，所以这里用整行而不是第一个词。
          const requested = keyword === STATUS_KEYWORD ? '' : raw
          const result = state.status(requested)

          if (!result.ok) {
            // 没有项目时 /manager 不是「报个错」，而是把项目立起来的入口。
            if (!requested && result.problem.includes('还没有项目')) {
              return bootstrap(ctx, invocation)
            }
            return { kind: 'error', text: result.problem }
          }
          return { kind: 'success', text: formatStatus(result.project) }
        },
      }),
    'project_manager: /manager command',
  )
}

/**
 * 两个工具的接线是一样的：解析会话工作区 → 交给状态机 → 失败就抛错。
 * 抛错而不是返回 ok:false，是为了让护栏落在工具返回值上：模型看到的是一次失败。
 */
function registerTool(ctx, stateFor, { name, description, parameters, run }) {
  ctx.effect(
    () =>
      ctx.tools.register({
        name,
        description,
        parameters,
        output: TEXT_OUTPUT,
        async execute(args, exec) {
          const state = await stateFor(exec.agent)
          const result = await run(args, state, exec)
          if (!result.ok) throw new Error(result.problem)
          return { ok: true, text: result.text }
        },
      }),
    `project_manager: ${name} tool`,
  )
}