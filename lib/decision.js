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

const PENDING = RECORD_STATUS.needsUserVerification
const BLOCKED = RECORD_STATUS.blocked
const RUNNING = RECORD_STATUS.running
const RETURNED = RECORD_STATUS.returned

/** 某一部分最近一条记录。展示面取材料也用它，别再各写一份 filter/pop。 */
export function latestRecord(records, partId) {
  return (records ?? []).filter((record) => record.partId === partId).pop()
}

/** 最近一条是「待确认」的那些部分。 */
function pendingParts(project) {
  return (project.parts ?? []).filter(
    (part) => latestRecord(project.records, part.id)?.status === PENDING,
  )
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

  const anomaly =
    pending.length > 1
      ? `记录里同时有多个部分在等确认（${pending
          .map((part) => part.id)
          .join('、')}），这不正常：先看一眼 parts.md`
      : ''

  return { pending, blocked, inFlight, anomaly }
}

/**
 * 此刻等用户裁决的那一件事。优先级：批准计划 → 解除阻塞 → 判断型确认 → 收尾验收。
 *
 * 同时开着的其余几件不藏起来，也不做第二张卡：以 `alsoWaiting` 的数目示人。
 * 状态坏了（多个部分同时待确认）时不猜一个：`kind` 为空，`problem` 照宿主原话。
 */
export function openDecision(project) {
  if (!project) return nothing()
  // 放弃的项目没有「等用户裁决」这回事：给了卡点下去只会被宿主机拒绝。
  if (project.phase === PHASE.abandoned) return nothing()

  const pending = pendingParts(project)
  const blocked = blockedParts(project)

  // 多个部分同时待确认不是「多张卡」，是记录坏了 —— 状态机决定确认谁时也这么判。
  const { anomaly } = waitingOf(project)

  const open = []

  if (project.phase === PHASE.awaitingApproval && project.approved !== true) {
    open.push({
      kind: 'approve-plan',
      partsCount: (project.parts ?? []).length,
      criteriaCount: (project.acceptance ?? []).length,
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

  if (!anomaly && pending.length === 1) {
    const part = pending[0]
    const latest = latestRecord(project.records, part.id)
    open.push({
      kind: 'confirm-part',
      partId: part.id,
      title: part.title,
      summary: latest?.summary ?? '',
      evidence: latest?.evidence ?? [],
      actions: {
        yes: { action: 'confirmPart', partId: part.id },
        no: { action: 'declinePart', partId: part.id, requiresReason: true },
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
      actions: {
        yes: { action: 'acceptProject' },
        no: { action: 'declineAcceptance', requiresReason: true },
      },
    })
  }

  if (anomaly) return { kind: null, problem: anomaly, alsoWaiting: open.length }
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
    }
  }

  if (project.allPartsVerified && project.phase !== PHASE.abandoned) {
    if (project.acceptancePending && last) {
      return {
        state: 'pending-confirmation',
        summary: last.summary ?? '',
        evidence: last.evidence ?? [],
      }
    }
    // 理由写在裁决记录的 `### 理由` 那一节里，读盘时同时填进 reason 与 summary。
    if (last?.status === RETURNED) return { state: 'returned', reason: last.reason ?? '' }
    return { state: 'needs-run' }
  }

  return { state: 'none' }
}
