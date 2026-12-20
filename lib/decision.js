/**
 * 开着的裁决，以及收尾验收走到哪一步 —— 这两句话只在这里说一次。
 *
 * 纯函数：进的是 `status().project`，出的是数据；不碰 IO、不改入参、只认识
 * phases.js 的阶段枚举与 records.js 的状态常量。任何展示面都不许再自己组合派生
 * 字段回答「现在等用户做什么」—— 见 docs/adr/0005-decision-owned-by-state-machine.md。
 *
 * 为什么裁决与收尾进度在同一个模块：它们读的是同一批派生字段
 * （`allPartsVerified` / `acceptancePending` / `acceptanceRun`），分开就会变成两份推导。
 */

import { PHASE } from './phases.js'
import { DERIVED_STATUS, RECORD_STATUS } from './records.js'
import { claimsOf, describeCheckForDisplay, overallCheckView } from './documents.js'
import { checkResultView, overallResultView } from './checks.js'

const PENDING = RECORD_STATUS.needsUserVerification
const BLOCKED = RECORD_STATUS.blocked
const RUNNING = RECORD_STATUS.running
const RETURNED = RECORD_STATUS.returned

/** 某一部分最近一条记录。展示面取材料也用它，别再各写一份 filter/pop。 */
export function latestRecord(records, partId) {
  return (records ?? []).filter((record) => record.partId === partId).pop()
}

/**
 * 某一部分最近一条**带检查结果**的记录。
 *
 * 「待确认」之后的确认 / 打回、以及阻塞解除这些裁决记录不复制 checks，
 * 所以「最近一次检查」要往回找带 checks 的那一条；老记录 / 在飞记录没有就返回 undefined。
 */
export function latestCheckedRecord(records, partId) {
  return (records ?? [])
    .filter((record) => record.partId === partId && (record.checks?.length ?? 0) > 0)
    .pop()
}

/** 最近一条是「待确认」的那些部分。 */
function pendingParts(project) {
  // 检查 / 声明后来改过并重批的部分：旧待确认材料已作废，不能再占「等你确认」的位置。
  const stale = new Set(project.stalePending ?? [])
  return (project.parts ?? []).filter(
    (part) => !stale.has(part.id) && latestRecord(project.records, part.id)?.status === PENDING,
  )
}

/** 一个待确认候选要摊给用户的材料：逐部分确认时每个候选一张卡。 */
function pendingCandidate(project, part) {
  const latest = latestRecord(project.records, part.id)
  return {
    partId: part.id,
    title: part.title,
    summary: latest?.summary ?? '',
    evidence: latest?.evidence ?? [],
    // 这张卡当时凭哪些检查结果 + 哪些声明快照点头：逐条摊开，不只给摘要。
    checks: (latest?.checks ?? []).map(checkResultView),
    // 覆盖的检查还是缺声明的旧检查：这张卡在补齐并批准前不能确认，卡片要照实说。
    missingClaims: (project.missingClaims ?? []).filter((id) => (part.covers ?? []).includes(id)),
  }
}

/**
 * 最近一次收尾验收留下的 AC 检查与整体核对材料。
 *
 * 确认 / 打回 / 完成这些裁决记录不复制 checks / overall，所以要往回找带材料的
 * 那一轮；旧记录没有快照时 checkResultView 会标「旧记录未保存检查声明」。
 */
function latestAcceptanceMaterial(runs) {
  const source = [...(runs ?? [])]
    .reverse()
    .find((record) => (record.checks?.length ?? 0) > 0 || record.overall)
  return {
    checks: (source?.checks ?? []).map(checkResultView),
    overall: overallResultView(source?.overall),
  }
}

/**
 * 多个部分同时待确认时的「指名」提示：哪几个在等、怎么一次处理一个。
 *
 * 这不是坏状态：每个部分都真的在等用户点头，只是必须一次处理一个。
 * 状态机的无编号确认 / 打回路径把这句当 `problem` 交回去（见 `waitingOf`），
 * 状态文本也原样印它（见 lib/format.js:196）：同一条规矩只说一次，命令名跟着项目走。
 */
export function multiplePendingHint(ids, commandName = 'manager') {
  const first = ids[0]
  return `有多个部分同时等你确认（${ids.join('、')}）：请带上编号一次处理一个，例如 /${commandName} confirm ${first} 或 /${commandName} decline ${first} <理由>`
}

/** 卡住、等用户处理的部分：阻塞，或上一次进程断在半路的在飞。 */
function blockedParts(project) {
  const out = []
  for (const part of project.parts ?? []) {
    const latest = latestRecord(project.records, part.id)
    if (latest?.status === BLOCKED) {
      out.push({
        partId: part.id,
        title: part.title,
        status: 'blocked',
        need: latest.blockedReason ?? '',
      })
      continue
    }
    const interrupted = project.interrupted?.has?.(part.id) === true
    if (latest?.status === RUNNING && interrupted) {
      out.push({ partId: part.id, title: part.title, status: DERIVED_STATUS.interrupted, need: '' })
    }
  }
  return out
}

function nothing() {
  return { kind: null, alsoWaiting: 0 }
}

/**
 * 计划批准卡要摊开的材料：每条验收标准连同它的检查与声明原文。
 * 批准计划 = 收下每条检查及其声明，所以不能只给「几条」这个数字。
 */
function approvalCriteria(project) {
  return (project.acceptance ?? []).map((item) => ({
    id: item.id,
    text: item.text,
    check: describeCheckForDisplay(item.check),
    claims: claimsOf(item.check),
  }))
}

/**
 * 「此刻哪些部分在等用户、哪些在飞」—— 状态机与展示面共用这一份判定。
 *
 * 以前这份判定有五个实现：`nextPart`、`dispatchGate`、`decideConfirmation`、
 * `verifyPart` 的在飞检查、以及展示面的裁决。漂移的后果不是难看，是
 * 「面板说有东西在等、派分说可以派」——而错只出现在用户看得见的那一面。
 *
 * `resolvePart` 不在里面：它认的是**记录**里写着「blocked / running」的部分
 * （包括本进程正在跑的那种），比「在等用户」更宽。
 */
export function waitingOf(project) {
  const pending = pendingParts(project)
  const blocked = blockedParts(project)

  const inFlight = (project.parts ?? [])
    .filter((part) => {
      const status = project.partStatus?.[part.id]
      return status === RUNNING || status === DERIVED_STATUS.interrupted
    })
    .map((part) => ({
      partId: part.id,
      title: part.title,
      status: project.partStatus[part.id],
    }))

  // `anomaly` 这个名字是旧语义（当时把多个待确认当成记录坏了）留下的；保留键名是因为
  // 状态机的无编号确认 / 打回路径直接拿它当 `problem`。现在它的意思是「必须指名」。
  const anomaly =
    pending.length > 1
      ? multiplePendingHint(
          pending.map((part) => part.id),
          project.commandName,
        )
      : ''

  return { pending, blocked, inFlight, anomaly }
}

/**
 * 此刻等用户裁决的那一件事。优先级：批准计划 → 解除阻塞 → 判断型确认 → 收尾验收。
 *
 * 同时开着的其余几件不藏起来，也不做第二张卡：以 `alsoWaiting` 的数目示人。
 * 多个部分同时待确认是正常情形：逐条列出候选（每张候选自己带 partId 与材料），
 * 由用户一次确认 / 打回一个；单候选时保持旧的扁平形状。
 */
export function openDecision(project) {
  if (!project) return nothing()
  // 放弃的项目没有「等用户裁决」这回事：给了卡点下去只会被宿主机拒绝。
  if (project.phase === PHASE.abandoned) return nothing()

  const pending = pendingParts(project)
  const blocked = blockedParts(project)

  const open = []

  if (project.phase === PHASE.awaitingApproval && project.approved !== true) {
    open.push({
      kind: 'approve-plan',
      partsCount: (project.parts ?? []).length,
      criteriaCount: (project.acceptance ?? []).length,
      criteria: approvalCriteria(project),
      missingClaims: project.missingClaims ?? [],
      // 整体核对随计划一起批准：卡片、重批界面都从这里拿命令与声明原文。
      overallCheck: overallCheckView(project.verify),
      verifyPending: project.verifyPending === true,
      actions: {
        yes: { action: 'approvePlan' },
        no: { action: 'rejectPlan', requiresReason: true },
      },
    })
  }

  if (blocked.length > 0) {
    const only = blocked.length === 1 ? blocked[0] : null
    open.push({
      kind: 'unblock',
      ...(only ? { partId: only.partId, title: only.title, status: only.status } : {}),
      candidates: blocked,
      actions: {
        // 多个同时卡住时必须指名处理，所以这里只给动作、不给目标。
        // 解除要写一句说明（宿主这么要求），所以 yes 也要理由。
        yes: only
          ? { action: 'resolvePart', partId: only.partId, requiresReason: true }
          : { action: 'resolvePart', requiresReason: true },
        no: null,
      },
    })
  }

  if (pending.length === 1) {
    const candidate = pendingCandidate(project, pending[0])
    open.push({
      kind: 'confirm-part',
      ...candidate,
      actions: {
        yes: { action: 'confirmPart', partId: candidate.partId },
        no: { action: 'declinePart', partId: candidate.partId, requiresReason: true },
      },
    })
  } else if (pending.length > 1) {
    // 多个部分同时等确认：不替用户挑一个，逐条列出候选；动作名照旧由宿主给，
    // 面板与命令各自把「处理哪一个」补成 partId，一次处理一个。
    const candidates = pending.map((part) => pendingCandidate(project, part))
    open.push({
      kind: 'confirm-part',
      candidates,
      missingClaims: [...new Set(candidates.flatMap((item) => item.missingClaims))],
      actions: {
        yes: { action: 'confirmPart' },
        no: { action: 'declinePart', requiresReason: true },
      },
    })
  }

  // 收尾验收：全部部分都过了、结果也跑过了，只差用户点头。
  if (project.allPartsVerified && project.acceptancePending && !project.allDone) {
    const last = (project.acceptanceRun ?? [])[(project.acceptanceRun ?? []).length - 1]
    open.push({
      kind: 'confirm-acceptance',
      summary: last?.summary ?? '',
      evidence: last?.evidence ?? [],
      // 验收标准里还有旧检查缺声明：补齐并批准前，这一轮收尾结果不能点头。
      missingClaims: project.missingClaims ?? [],
      ...latestAcceptanceMaterial(project.acceptanceRun),
      actions: {
        yes: { action: 'acceptProject' },
        no: { action: 'declineAcceptance', requiresReason: true },
      },
    })
  }

  if (open.length === 0) return nothing()

  return { ...open[0], alsoWaiting: open.length - 1 }
}

/**
 * 收尾验收走到哪一步：还没到、该跑了、跑完等确认、上一轮被打回、已完成。
 *
 * 这不是裁决（它等的常常是主对话去跑一遍，而不是用户点一下），所以单独返回。
 * 状态值是固定的五种，展示面只按它排版。
 */
export function acceptanceStage(project) {
  if (!project) return { state: 'none' }

  const runs = project.acceptanceRun ?? []
  const last = runs[runs.length - 1]

  if (project.allDone) {
    // 完成那一步的记录是「用户确认」的裁决，它的理由不是这次收尾验收的摘要 ——
    // 摘要要看被确认的那次运行。
    const confirmed = [...runs].reverse().find((record) => record.status === PENDING)
    const source = confirmed ?? last
    return {
      state: 'done',
      summary: source?.summary ?? '',
      evidence: source?.evidence ?? [],
      ...latestAcceptanceMaterial(runs),
    }
  }

  if (project.allPartsVerified && project.phase !== PHASE.abandoned) {
    if (project.acceptancePending && last) {
      return {
        state: 'pending-confirmation',
        summary: last.summary ?? '',
        evidence: last.evidence ?? [],
        ...latestAcceptanceMaterial(runs),
      }
    }
    // 理由写在裁决记录的 `### 理由` 那一节里，读盘时同时填进 reason 与 summary。
    if (last?.status === RETURNED) {
      return { state: 'returned', reason: last.reason ?? '', ...latestAcceptanceMaterial(runs) }
    }
    // 旧待确认 / 已确认的收尾结果因检查或声明改过并重批而作废：不是「等确认」，
    // 也不能直接确认，必须重新跑一遍收尾验收。旧材料留在历史里，标明已作废。
    if (project.acceptanceStale === true) {
      return {
        state: 'needs-run',
        stale: true,
        summary: last?.summary ?? '',
        evidence: last?.evidence ?? [],
        ...latestAcceptanceMaterial(runs),
      }
    }
    return { state: 'needs-run' }
  }

  return { state: 'none' }
}
