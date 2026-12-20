/**
 * 验收标准的身份与四把指纹。
 *
 * 「这份验收标准被用户收下了」其实是四件事一起发生：内容指纹（acceptanceHash）、
 * 编号登记（acceptanceIds，删掉的编号要记成退役）、每条检查的指纹（checkApprovals）、
 * 契约文件的指纹（contract）。它们以前散在五个动作里、靠记性一起更新；
 * 漏一个的表现是**静默的**：某条路径把旧指纹当成新的，之后验收就不再成立。
 *
 * 纯函数：进的是 project 与 acceptance，出的是要写的字段（patch）或一句问题。
 * 不碰 store、也不判断「是不是用户」——那是状态机的事。
 */

import {
  acceptanceFingerprint,
  checkFingerprint,
  checkVerify,
  missingClaimItems,
  missingClaimsProblem,
  reconcileAcceptanceIds,
} from './documents.js'

/** 启动项目时登记编号：从现在起，这些编号只会被标记退役，不会被复用。 */
export function registrationPatch(acceptance) {
  return {
    acceptanceIds: acceptance.map((item) => ({ id: item.id, retired: false })),
  }
}

/**
 * 每条标准「怎么验」的指纹：批准时钉下来，之后可以单独重新批准。
 *
 * 整份计划重新批准时，没变的检查保留原来的批准时间与「上次变过」的时间；
 * 变过的检查记下这次批准时间（`chg`），让按旧检查 / 旧声明得出的结果失效；
 * 第一次出现的检查没有「变过」，`chg` 留空。
 */
export function checkApprovalEntries(acceptance, at, previous = []) {
  const known = new Map((previous ?? []).map((entry) => [entry.id, entry]))
  return acceptance.map((item) => {
    const hash = checkFingerprint(item.check)
    const before = known.get(item.id)
    if (before && before.hash === hash) {
      return {
        id: item.id,
        hash,
        at: before.at ?? at,
        chg: before.chg ?? '',
      }
    }
    return { id: item.id, hash, at, chg: before ? at : '' }
  })
}

/**
 * 契约文件指纹。全都在就给 hashed；一个读不到就报问题 ——
 * 验收依据在批准时就必须存在，否则「钉住」这件事无从谈起。
 */
export function hashContract(entries, fileHash) {
  if (entries.length === 0) return { hashed: [] }
  if (typeof fileHash !== 'function') {
    return { problem: '契约文件要有指纹才能批准，但插件没有拿到文件指纹能力' }
  }

  const hashed = []
  for (const entry of entries) {
    const value = fileHash(entry.path)
    if (!value) {
      return { problem: `契约文件「${entry.path}」读不到：验收依据必须在批准时就存在` }
    }
    hashed.push({ path: entry.path, hash: value })
  }
  return { hashed }
}

/**
 * 批准 = 把当前这份验收标准整个收下。四把指纹必须一起写。
 * @returns {{patch: object} | {problem: string}}
 */
export function approvalPatch({ project, acceptance, at, fileHash, reapproveVerify = false }) {
  // 计划批准 = 连同每条检查的声明一起收下。缺声明的标准不能靠「先批准、以后补」混过去；
  // 旧项目要先补写声明、逐条批准检查（/manager approve-criteria），再回来批准计划。
  const claimProblem = missingClaimsProblem(acceptance)
  if (claimProblem) {
    const command = project.commandName ?? 'manager'
    const step = reapproveVerify
      ? `先在 acceptance.md 补写声明（不改标准正文），再用 /${command} approve 重新批准计划（只重钉整体核对）；补写后的 AC 检查再用 /${command} approve-criteria 逐条批准`
      : `先在 acceptance.md 补写声明（不改标准正文），再用 /${command} approve 批准计划`
    return {
      problem: `计划批准前每条检查都要写全声明：${claimProblem} —— ${step}`,
    }
  }

  // 整体核对若存在，也带同一套声明进入计划批准；它没有自己的单条批准入口。
  const verify = project.verify ?? null
  const verifyProblem = verify ? checkVerify(verify) : ''
  if (verifyProblem) return { problem: `计划批准前整体核对也要写全合法声明：${verifyProblem}` }

  // 只重钉整体核对：不动 AC 检查的批准、批准时间与「需重验」变化时间。
  if (reapproveVerify) {
    // 整段整体核对被删掉了也算改过：这次重新批准收下的是「没有整体核对」。
    if (!verify) return { patch: { verifyApproval: null } }
    return { patch: { verifyApproval: { hash: checkFingerprint(verify), at } } }
  }

  const reconciled = reconcileAcceptanceIds(project.acceptanceIds ?? [], acceptance)
  if (reconciled.problem) return { problem: reconciled.problem }

  const contract = hashContract(project.contract ?? [], fileHash)
  if (contract.problem) return { problem: contract.problem }

  return {
    patch: {
      acceptanceHash: acceptanceFingerprint(acceptance),
      acceptanceIds: reconciled.ids,
      checkApprovals: checkApprovalEntries(acceptance, at, project.checkApprovals),
      // 整体核对有独立的一把批准指纹；没有整体核对时写 null，渲染器不写这一行。
      // 显式写 null 是为了让「删掉整体核对后重新批准」能清掉旧的批准记录。
      verifyApproval: verify ? { hash: checkFingerprint(verify), at } : null,
      // 没有契约文件就不写这一位：保持 project.md 里原来没有这行。
      ...(project.contract?.length ? { contract: contract.hashed } : {}),
    },
  }
}

/**
 * 重开验收标准（用户手改过 acceptance.md 之后）：重算内容指纹、补登记退役的编号。
 * 检查的指纹要等下一次批准才算数。
 */
export function criteriaPatch({ project, acceptance }) {
  const reconciled = reconcileAcceptanceIds(project.acceptanceIds ?? [], acceptance)
  if (reconciled.problem) return { problem: reconciled.problem }

  return {
    patch: {
      acceptanceHash: acceptanceFingerprint(acceptance),
      acceptanceIds: reconciled.ids,
    },
  }
}

/** 只重新批准某几条「检查」：保留其余条目的批准时间，把这几个换成现在。 */
export function refreshCheckApprovals({ project, ids, at }) {
  const known = new Map((project.checkApprovals ?? []).map((entry) => [entry.id, entry]))

  for (const id of ids) {
    const item = project.acceptance.find((candidate) => candidate.id === id)
    if (!item) return { problem: `验收标准 ${id} 不存在` }
    // 缺声明的旧检查不能被单独批准：先让主对话补写、用户再批，不能把「没声明」钉成「已批准」。
    const [missing] = missingClaimItems([item])
    if (missing) {
      const fields = missing.fields.map((label) => `「${label}」`).join('')
      return {
        problem: `验收标准 ${id}「${item.text}」的检查还缺声明${fields}：先补齐声明，再用 /${project.commandName ?? 'manager'} approve-criteria 批准这一条`,
      }
    }
    known.set(id, { id, hash: checkFingerprint(item.check), at, chg: at })
  }

  return {
    patch: {
      checkApprovals: project.acceptance
        .filter((item) => known.has(item.id))
        .map((item) => known.get(item.id)),
    },
  }
}

/** 契约文件被改过、或被删掉的那些路径；空数组表示没动过。 */
export function brokenContractPaths(project, fileHash) {
  const entries = project.contract ?? []
  if (entries.length === 0) return []
  if (typeof fileHash !== 'function') return entries.map((entry) => entry.path)

  return entries
    .filter((entry) => entry.hash && fileHash(entry.path) !== entry.hash)
    .map((entry) => entry.path)
}
