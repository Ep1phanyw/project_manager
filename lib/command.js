/**
 * `/manager` 命令：裸入口与十三个关键字的分派与回话。
 *
 * 它是**唯一的武装入口**：任何一次调用（含 `doctor`、错误输入）都先武装本会话，再分派。
 * 每个分支只做一件事：把用户这次裁决交给状态机，再把人话交回去。
 * 判定、校验、状态迁移都在状态机里；这里不该出现任何规则。
 *
 * 裸 `/manager`（不带参数）不是「看状态」而是**新建项目的入口**：任何会话都先排
 * 「新建项目引导」进会话（正文与探测在 `lib/host.js` 的 `bootstrap` / `lib/skills.js`
 * 的 `newProjectBrief`），看状态改走 `/manager status` 或 `/manager <项目名>`。
 */

import { formatApprovalMaterial, formatStatus } from './format.js'

/**
 * 确认 / 打回一个部分时可以带编号：首个词形如 `P3` 就是「哪一个部分」，
 * 后面的整段仍是说明 / 理由（所以要按整行拼回去，不能只取一个词）。
 */
function splitPartAndRest(text) {
  const tokens = String(text ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (tokens.length > 0 && /^P\d+$/.test(tokens[0])) {
    return { part: tokens[0], rest: tokens.slice(1).join(' ') }
  }
  return { part: '', rest: tokens.join(' ') }
}

export function registerCommand({ ctx, stateFor, deps }) {
  const { doctorReport, bootstrap, listProjects, commandName, arming, notifyDecision } = deps
  const COMMAND_NAME = commandName

  if (typeof arming?.arm !== 'function' || typeof arming?.isArmed !== 'function') {
    // 没有武装表就不该注册这个命令：它同时是「工具为什么能用」的唯一解释。
    throw new Error('registerCommand 需要会话武装：/manager 是唯一的武装入口')
  }

  // 关键字就是命令的动词表；只有这个文件认识它们。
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

  ctx.effect(
    () =>
      ctx.commands.register({
        name: COMMAND_NAME,
        description:
          '运行任意一次 /manager 都会武装本会话（之后本会话的插件工具才可用）。裸 /manager 开始新建项目（任何会话都行，已有项目也不拦）；/manager status（或 /manager <项目名>）看项目状态。计划与审批：/manager approve 批准计划（整体核对改过时用它重新批准计划），/manager reject [理由] 驳回，/manager confirm [P编号] [说明] 确认等你点头的部分（多个同时等时带编号），/manager decline [P编号] [理由] 打回，/manager resolve [说明] 解除阻塞，/manager accept 确认收尾验收，/manager abandon [理由] 放弃项目，/manager criteria 重开验收标准，/manager migrate 迁移旧格式项目，/manager contract 重新钉契约指纹，/manager approve-criteria [AC-n] 单独批准改了检查的标准（旧项目补写检查声明后也用它逐条批准），/manager doctor 自检，/manager <项目名> 指定项目',
        input: { hint: '[（不带参数 = 新建项目）| status | approve | reject [理由] | confirm [P编号] [说明] | decline [P编号] [理由] | resolve [说明] | accept [说明] | abandon [理由] | criteria | migrate | contract | approve-criteria [AC-n] | doctor | 项目名]' },
        async handler(invocation) {
          // 武装写在分派之前：doctor / status 自己也要能跑，而且任何一次调用都算授权。
          arming.arm(invocation.agent)
          const result = await dispatch(invocation)
          const { decision = null, ...reply } = result

          // 裁决成功之后才唤起主对话：通知是「唤醒」，不是裁决本身。
          // 发不出去就由宿主静默退回「待通知」，这里绝不让它改变裁决结果。
          if (reply.kind === 'success' && decision !== null && typeof notifyDecision === 'function') {
            try {
              await notifyDecision(invocation.agent, decision)
            } catch {
              // 通知失败不影响这次裁决
            }
          }

          const line = armedLine(invocation.agent)
          return { ...reply, text: `${String(reply.text ?? '').trimEnd()}\n\n${line}` }
        },
      }),
    'project_manager: /manager command',
  )

  /** 本次调用的武装交代：跑完 /manager，本会话就能用工具了；拿不到会话 id 时如实说。 */
  function armedLine(agent) {
    return arming.isArmed(agent)
      ? `本会话已武装：本会话的 ${COMMAND_NAME}_* 工具与流程技能正文已放行（武装只记在进程内，新会话或 DSH 重启要重新 /${COMMAND_NAME}）。`
      : `没能武装这个会话：拿不到它的会话 id —— 换回正常会话再运行 /${COMMAND_NAME}。`
  }

  async function dispatch(invocation) {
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

    // 裸 /manager（不带参数）改成**新建项目**的入口：任何会话都先排「新建项目引导」
    // 进会话，工作区已有项目也不拦。这一步不看项目状态 —— 看状态是 `status` 的活。
    // 引导的探测与正文在宿主侧（`lib/host.js` 的 `bootstrap` / `lib/skills.js` 的 `newProjectBrief`）。
    if (raw === '') return bootstrap(ctx, invocation)

    const state = await stateFor(invocation.agent)

    // 多个项目时用 @项目名 指定；不写就按「只有一个项目」处理。
    const targeted = rest[0]?.startsWith('@') ? rest[0].slice(1) : undefined
    const args = (targeted === undefined ? rest : rest.slice(1)).join(' ')

    /**
     * 裁决成功时随回话带上的描述：命令只说「用户做了什么」。
     * 通知文案与投递都归 lib/host.js —— 命令这一层不拼给模型看的话。
     * 项目目录名（slug）要解析一次：面板那条路找不到会话时，待通知记在那个目录里。
     */
    function decided(action, { requested = targeted, ...extra } = {}) {
      let project = ''
      try {
        const loaded = state.status(requested)
        project = loaded.ok ? loaded.project.slug : ''
      } catch {
        project = ''
      }
      return { action, project, ...extra }
    }

    if (keyword === APPROVE_KEYWORD) {
      const requested = targeted ?? (args || undefined)
      const result = state.approvePlan({ by: 'user', project: requested })
      if (!result.ok) return { kind: 'error', text: result.problem }

      const warn =
        result.preRunGreen?.length > 0
          ? `\n\n注意：这些检查在开工前就已经通过，可能没在测你要做的事：${result.preRunGreen.join('、')}`
          : ''

      // 批准计划 = 收下每条检查及其声明：回话里把收下的声明摊开，不能只报「已批准」。
      const loaded = state.status(requested)
      const material = loaded.ok
        ? formatApprovalMaterial(loaded.project.acceptance, { verify: loaded.project.verify })
        : ''

      return {
        kind: 'success',
        text:
          (result.verifyReapproved
            ? '整体核对已重新批准，计划继续有效；已有逐条检查的批准与「需重验」时间保持不动。'
            : '计划已批准，可以开始派分部分了。') +
          `${material ? `\n\n${material}` : ''}${warn}`,
        decision: decided('approvePlan', { requested }),
      }
    }

    if (keyword === REJECT_KEYWORD) {
      const result = state.rejectPlan({ by: 'user', project: targeted, reason: args })
      if (!result.ok) return { kind: 'error', text: result.problem }
      return {
        kind: 'success',
        text: '计划已驳回，回到规划阶段，可以重新提交。',
        decision: decided('rejectPlan', { reason: args }),
      }
    }

    if (keyword === CONFIRM_KEYWORD) {
      // 多个部分同时待确认时按编号处理其中一个；不带编号、只剩一个时照旧。
      const { part, rest: reason } = splitPartAndRest(args)
      const result = state.confirmPart({
        by: 'user',
        project: targeted,
        reason,
        ...(part ? { part } : {}),
      })
      if (!result.ok) return { kind: 'error', text: result.problem }
      return {
        kind: 'success',
        text: `部分 ${result.part.id} 已确认，循环可以继续了。`,
        decision: decided('confirmPart', { reason, part: result.part.id }),
      }
    }

    if (keyword === ABANDON_KEYWORD) {
      const result = state.abandonProject({ by: 'user', project: targeted, reason: args })
      if (!result.ok) return { kind: 'error', text: result.problem }
      return {
        kind: 'success',
        text: '项目已标记为放弃。状态文件留着当存档；要接着做请用别的名字重新 manager_start。',
        decision: decided('abandonProject', { reason: args }),
      }
    }

    if (keyword === CRITERIA_KEYWORD) {
      const result = state.reopenCriteria({ by: 'user', project: targeted })
      if (!result.ok) return { kind: 'error', text: result.problem }
      return {
        kind: 'success',
        text: `已按当前的 acceptance.md 重新读入 ${result.count} 条验收标准，退回待批准 —— 用 /${COMMAND_NAME} approve 重新批准。`,
        decision: decided('reopenCriteria'),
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
        decision: decided('migrateProject'),
      }
    }

    if (keyword === APPROVE_CRITERIA_KEYWORD) {
      const ids = args.split(/\s+/).filter(Boolean)
      const result = state.approveCriteria({ by: 'user', project: targeted, ids })
      if (!result.ok) return { kind: 'error', text: result.problem }
      const material =
        Array.isArray(result.approved) && result.approved.length > 0
          ? `\n\n${formatApprovalMaterial(result.approved, {
              title: '这次批准的检查及其声明：',
              note: '只批准了这几条；其余检查的批准时间与状态保持不动。',
            })}`
          : ''
      return {
        kind: 'success',
        text: `已批准这些标准的检查：${result.ids.join('、')}。覆盖它们、按旧检查 / 旧声明验过或等确认的部分标成了「需重验」，旧的待确认结果不能再点头，可以重新派分。${material}`,
        decision: decided('approveCriteria', { ids: result.ids }),
      }
    }

    if (keyword === CONTRACT_KEYWORD) {
      const result = state.reopenContract({ by: 'user', project: targeted })
      if (!result.ok) return { kind: 'error', text: result.problem }
      return {
        kind: 'success',
        text: `契约文件已重新钉指纹（${result.count} 个），退回待批准 —— 用 /${COMMAND_NAME} approve 确认之后才能继续。`,
        decision: decided('reopenContract'),
      }
    }

    if (keyword === ACCEPT_KEYWORD) {
      const result = state.acceptProject({ by: 'user', project: targeted, reason: args })
      if (!result.ok) return { kind: 'error', text: result.problem }
      return {
        kind: 'success',
        text: '收尾验收已确认 —— 项目完成。',
        decision: decided('acceptProject', { reason: args }),
      }
    }

    if (keyword === DECLINE_KEYWORD) {
      // 打回到「部分」还是「收尾验收」，由状态机的裁决决定：命令只转发，不重写回退。
      const loaded = state.status(targeted)
      const decision = loaded.ok ? loaded.project.decision : null
      const no = decision?.actions?.no ?? null
      if (!no) {
        // 没有动作可用时把宿主那句原话交回去，别吞成「没有等你打回的东西」。
        return {
          kind: 'error',
          text: loaded.ok
            ? decision?.problem || '现在没有等你打回的东西。'
            : loaded.problem,
        }
      }

      // 打回一个部分可以带编号，理由仍是必填；收尾验收的打回没有编号这回事。
      const { part, rest: reason } = no.action === 'declinePart'
        ? splitPartAndRest(args)
        : { part: '', rest: args }
      const result = state[no.action]({
        by: 'user',
        project: targeted,
        reason,
        ...(part ? { part } : {}),
      })
      if (!result.ok) return { kind: 'error', text: result.problem }

      return {
        kind: 'success',
        text:
          no.action === 'declineAcceptance'
            ? '收尾验收已打回，改完再跑一遍验收标准。'
            : `部分 ${result.part.id} 已打回，会重新派分。`,
        decision: decided(no.action, { reason, part: result.part?.id }),
      }
    }

    if (keyword === RESOLVE_KEYWORD) {
      const result = state.resolvePart({ by: 'user', project: targeted, reason: args })
      if (!result.ok) return { kind: 'error', text: result.problem }
      return {
        kind: 'success',
        text: `部分 ${result.part.id} 已解除，可以重新派分。`,
        decision: decided('resolvePart', { reason: args, part: result.part.id }),
      }
    }

    // 项目名可能带空格，所以这里用整行而不是第一个词。
    const requested = keyword === STATUS_KEYWORD ? '' : raw
    const result = state.status(requested)

    if (!result.ok) {
      // 看状态但工作区还没有项目：只回一句，不排流程 —— 新建项目是裸 /manager 的事。
      // 多个项目、状态读不出来等其它情形，把状态机 / 读取层的原话交回去。
      if (keyword === STATUS_KEYWORD) {
        return (await listProjects(invocation.agent)).length === 0
          ? { kind: 'success', text: `这个工作区还没有项目；敲 /${COMMAND_NAME} 开始建一个。` }
          : { kind: 'error', text: result.problem }
      }

      // `/manager <项目名>`：这个名字可能对着一张还没立项的地图 —— 按那张地图「接着解」；
      // 对不上就把原话交回去。
      const guided = await bootstrap(ctx, invocation, { requested })
      if (guided) return guided
      return { kind: 'error', text: result.problem }
    }
    return { kind: 'success', text: formatStatus(result.project) }
  }
}
