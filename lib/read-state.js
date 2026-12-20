/**
 * 只读路径：把一个项目解析成「它现在是什么样」。
 *
 * 只需要 store（外加命令名、证据类型、进程号三个配置项）；派分、执行检查、快照、
 * 写日志一概不碰 —— 所以只看不动的调用方（项目面板）不该为此装配一个状态机。
 *
 * 返回值形状固定：要么 `{ ok: true, project }`，要么 `{ ok: false, problem }`。
 */

import { acceptanceStage, latestRecord, openDecision } from './decision.js'
import {
  FORMAT_VERSION,
  acceptanceFingerprint,
  checkFingerprint,
  claimsMissing,
  parseAcceptance,
  parseLegacyAcceptance,
  parsePlan,
  parseProject,
} from './documents.js'
import { PHASE } from './phases.js'
import { EVIDENCE_TYPES } from './plan-rules.js'
import { DERIVED_STATUS, RECORD_STATUS, isVerdictStatus, parseRecords } from './records.js'
import { checkName, reasonOf, slugOf, trimmedText } from './text.js'

/** 决定计划批不批准的那几种审批记录：别的（改标准、重钉契约）不撤销批准。 */
export const DECISIVE_APPROVALS = ['approved', 'rejected', 'revised', 'abandoned']


/**
 * ── 前置条件：默认措辞在这里，逐条列一次 ──────────────────────────
 *
 * 这些判断被五个入口共用，但**没有**合成一个闸门：各入口查的子集与顺序是有意不同的
 * （报阻塞不查契约、收尾不查记录与批准、派分先查验收标准再查批准）。
 * 顺序不同意味着「两种损坏同时存在时先报哪一条」不同 —— 改动它会改变用户看到的
 * 第一句话，所以 test/gate.test.js 逐格钉住了文案与顺序。
 *
 * 这里给的是**读路径与大多数写入口**的说法。批准/驳回那一处按自己的语境重说一遍
 * （「审批记录读不懂，不敢动」「计划读不出来，不能批准」），因为它要回答的是
 * 「这一步为什么做不了」，不是「状态读成什么样」。改文案之前先看那张闸门表。
 *
 * 部分记录读不懂时，所有会写记录的操作都要停：否则它们在空记录上继续跑，
 * 下一次写盘就把读不懂的历史整段覆盖掉。
 */
export function recordsProblem(project) {
  return project.recordsProblem
    ? `部分记录读不懂，先修好 parts.md 再操作：${project.recordsProblem}`
    : ''
}

export function approvalProblem(project) {
  return project.approvalProblem
    ? `审批记录读不懂，无法确认计划是否批准：${project.approvalProblem}`
    : ''
}

export function planProblem(project) {
  return project.planProblem ? `计划读不出来：${project.planProblem}` : ''
}

export function acceptanceProblem(project) {
  return project.acceptanceProblem ?? ''
}

export function plannedProblem(project) {
  return (project.parts ?? []).length === 0 ? '还没有计划；先提交一份计划' : ''
}

/**
 * 每个部分「验收站得住」时，那条结论所依据的结果是什么时候产出的。
 *
 * 一条 accepted 记录只有前面紧挨着同部分、同轮次、带证据的 done 记录时才算数；
 * 一条 confirmed 记录也只有前面是同轮次、带证据的待确认记录时才算数。
 * 这样手写一行「- 状态：accepted」绕不过验收 —— 它得连同前置的候选完成一起伪造。
 *
 * 时间取「结果产出的那一刻」：accepted 就是那条验收记录自己的时间；confirmed 是
 * 用户点头依据的那条待确认记录的时间（点头本身不跑检查）。之后这个部分再有新的
 * 派分 / 回报记录，旧结论就不再代表现在 —— 要等新的验收结论成立。
 */
function verificationStandings(records) {
  const verified = new Map()
  const last = new Map()

  for (const record of records) {
    const previous = last.get(record.partId)

    if (record.status === RECORD_STATUS.accepted) {
      const stands =
        previous !== undefined &&
        previous.status === RECORD_STATUS.done &&
        previous.attempt === record.attempt &&
        previous.evidence.length > 0

      if (stands) verified.set(record.partId, record.at)
      else verified.delete(record.partId)
    } else if (record.status === RECORD_STATUS.confirmed) {
      const stands =
        previous !== undefined &&
        previous.status === RECORD_STATUS.needsUserVerification &&
        previous.attempt === record.attempt &&
        previous.evidence.length > 0

      if (stands) verified.set(record.partId, previous.at)
      else verified.delete(record.partId)
    } else {
      // 打回、解除、重新派分、新的候选完成……旧结论都不再代表现在，要重新验收。
      verified.delete(record.partId)
    }

    last.set(record.partId, record)
  }

  return verified
}

/** 站得住的验收通过部分（只要编号；时间由内部判定用）。 */
export function verifiedParts(records) {
  return new Set(verificationStandings(records).keys())
}



/** 只读用例的装配：给 store 与配置项，拿回 resolveProject / load。 */
export function createReader({
  store,
  commandName = 'manager',
  processId = String(process.pid),
  evidenceTypes = EVIDENCE_TYPES,
} = {}) {
  if (!store || typeof store.read !== 'function') throw new Error('createReader: 缺少 store')
  function resolveProject(requested) {
    const wanted = trimmedText(requested)

    if (wanted) {
      const problem = checkName(wanted)
      if (problem) return { problem }
      return { slug: slugOf(wanted) }
    }

    let slugs
    try {
      slugs = store.listProjects()
    } catch (error) {
      return { problem: `读不了项目列表：${reasonOf(error)}` }
    }

    if (slugs.length === 0) return { problem: '还没有项目；先在主对话里启动一个项目' }
    if (slugs.length > 1) {
      return {
        problem: `有多个项目：${slugs.join('、')} —— 请指定一个（/${commandName} <项目名>）`,
      }
    }
    return { slug: slugs[0] }
  }

  /** 唯一的状态读取形状：要么 `{ ok: true, project }`，要么 `{ ok: false, problem }`。 */
  function load(input, { allowAbandoned = false, allowLegacy = false } = {}) {
    const resolved = resolveProject(input?.project)
    if (resolved.problem) return { ok: false, problem: resolved.problem }

    const slug = resolved.slug
    let raw
    try {
      raw = store.read(slug)
    } catch (error) {
      return { ok: false, problem: `项目「${slug}」的状态读不出来：${reasonOf(error)}` }
    }
    if (raw === null) return { ok: false, problem: `找不到项目「${slug}」` }

    let fields
    try {
      fields = parseProject(raw.project)
    } catch (error) {
      return { ok: false, problem: `项目「${slug}」的状态文件读不懂：${reasonOf(error)}` }
    }

    // 旧格式的项目只许看：要动它，先显式迁移。
    const legacy = !fields.formatVersion || fields.formatVersion < FORMAT_VERSION
    if (legacy && !allowLegacy) {
      return {
        ok: false,
        problem: `项目「${slug}」是旧格式（v${fields.formatVersion || 1}）：先用 /${commandName} migrate 迁移`,
      }
    }

    let acceptance
    try {
      acceptance = legacy ? parseLegacyAcceptance(raw.acceptance) : parseAcceptance(raw.acceptance)
    } catch (error) {
      return { ok: false, problem: `项目「${slug}」的验收标准读不出来：${reasonOf(error)}` }
    }

    // 放弃的项目只允许看状态，别的操作一律停手 —— 文件留着当存档。
    if (fields.phase === PHASE.abandoned && !allowAbandoned) {
      return {
        ok: false,
        problem: `项目「${slug}」已经放弃；要接着做请用别的名字重新 manager_start`,
      }
    }

    // 批准之后验收标准被改过，就不是用户批过的那一份了。
    // 旧格式的指纹算法不一样，比对没有意义，跳过。
    const acceptanceProblem =
      !legacy &&
      fields.acceptanceHash &&
      fields.acceptanceHash !== acceptanceFingerprint(acceptance)
        ? '验收标准在这次批准之后被改过：重新批准才算数'
        : ''

    // 计划读不出来只降级计划本身：目标与验收标准仍然要看得见。
    let parts = []
    let planProblem = ''
    try {
      parts = parsePlan(raw.plan, evidenceTypes, acceptance, { contract: fields.contract })
    } catch (error) {
      planProblem = reasonOf(error)
      // 读路径不能因为「计划与当前标准对不上」（例如用户刚手改完 acceptance.md）
      // 就看不见部分：部分身份要靠 parts 里的定义算，看不见会在重新提交时
      // 把已验收的记录整批丢掉。所以格式问题照旧报，语义问题降级读一遍。
      try {
        parts = parsePlan(raw.plan, evidenceTypes, acceptance, {
          contract: fields.contract,
          validate: false,
        })
      } catch {
        parts = []
      }
    }

    // 部分记录读不出来也只降级它自己。
    let records = []
    let recordsProblem = ''
    try {
      records = parseRecords(raw.parts)
    } catch (error) {
      recordsProblem = reasonOf(error)
    }

    const partStatus = {}
    for (const record of records) partStatus[record.partId] = record.status

    // 验收通过必须站得住：它前面得有一条同轮次、带证据的候选完成记录。
    // 同时记下每条结论依据的结果产出时间，供「检查改过并重批后旧结论失效」对照。
    const verifiedAt = verificationStandings(records)
    const verified = new Set(verifiedAt.keys())
    for (const [id, status] of Object.entries(partStatus)) {
      if (status === RECORD_STATUS.accepted && !verified.has(id)) {
        partStatus[id] = DERIVED_STATUS.unverifiedAcceptance
      }
    }

    // 单条检查批准、契约指纹更新这类记录不改变「计划是否被批准」。
    const DECISIVE = new Set(DECISIVE_APPROVALS)
    const lastDecisive = [...fields.approvals].reverse().find((entry) => DECISIVE.has(entry.kind))
    const wasApproved = lastDecisive?.kind === 'approved'
    // 最近一次「批准计划」的时间：之后再批准过（整体核对重批、重新批准计划），
    // 早先跑出的收尾验收结果就不代表当前批准下的验收标准了。
    const lastApprovedAt =
      [...fields.approvals].reverse().find((entry) => entry.kind === 'approved')?.at ?? ''

    // 整体核对有自己独立的一把批准指纹。旧项目（没有这条批准记录）只允许
    // 「没有声明的旧整体核对 + 已批准」按原来的批准读；一旦补了声明，就算改过、要重批计划。
    // verifyApproval.at 是最近一次（重新）批准整体核对的时间，供「旧结果作废」判定对照。
    const verifyDefined = Boolean(fields.verify?.command)
    const verifyMissingClaims = verifyDefined && claimsMissing(fields.verify)
    const verifyHash = verifyDefined ? checkFingerprint(fields.verify) : ''
    const verifyApproval = fields.verifyApproval ?? null
    const verifyApproved = !verifyDefined
      ? !verifyApproval // 批准过整体核对、后来把整段删了：同样算改过，要重新批准计划
      : verifyApproval
        ? verifyApproval.hash === verifyHash
        : wasApproved && verifyMissingClaims
    const verifyPending = wasApproved && !verifyApproved
    // 整体核对批准失效 = 当前计划批准失效：派分、验收、收尾与单条检查批准全部停住，
    // 回到既有的「待批准计划」形态。已通过的 AC 检查批准与「需重验」时间原样保留。
    const approved = wasApproved && !verifyPending

    // 哪些标准的「检查」还没被批准：没有「## 标准」一节的旧项目，只有「一条声明都没写」
    // 的老检查才按原来的「全部已批准」读；带了声明的检查必须有匹配的批准记录，
    // 否则就是待批准 —— 免得老项目靠宽容读法跳过「检查必须获批」这条规则。
    const checkApprovals = fields.checkApprovals ?? []
    const approvedChecks = new Map(checkApprovals.map((entry) => [entry.id, entry]))
    const pendingCriteria =
      checkApprovals.length === 0
        ? wasApproved
          ? acceptance
              .filter((item) => !claimsMissing(item.check))
              .map((item) => item.id)
          : []
        : acceptance
            .filter((item) => approvedChecks.get(item.id)?.hash !== checkFingerprint(item.check))
            .map((item) => item.id)

    // 格式 2 的旧文件里一条声明都没写的检查：仍可看、旧批准仍算数，但所有展示面
    // 都要点名「未声明证明范围（旧检查）」。缺声明与「检查变了」是两回事，分开记。
    // v1 旧格式项目（legacy）要先用 migrate，不走补声明这条路，这里不列它。
    const missingClaims = legacy
      ? []
      : acceptance.filter((item) => claimsMissing(item.check)).map((item) => item.id)

    /** 这些标准覆盖的检查，在这次结果产出之后变过并获批准了吗？ */
    const changedSince = (covers, when) =>
      covers.some((cover) => {
        const changed = approvedChecks.get(cover)?.chg ?? ''
        return changed !== '' && changed >= when
      })

    // 按旧检查 / 旧声明验过（或用户确认过）的部分：覆盖的标准在那次结果之后
    // 又被批准过（chg 是「检查真的变过」的批准时间）—— 旧结论失效，得重验。
    for (const [id, when] of verifiedAt) {
      const covers = parts.find((part) => part.id === id)?.covers ?? []
      if (changedSince(covers, when)) {
        verified.delete(id)
        partStatus[id] = DERIVED_STATUS.needsReverify
      }
    }

    // 正在等用户确认的部分：覆盖的检查 / 声明改过并重批后，旧待确认材料作废。
    // 它不再占「等你确认」的位置，回到需重验、可以重新派分与验收；旧记录照旧留在历史里。
    const stalePending = []
    for (const [id, status] of Object.entries(partStatus)) {
      if (status !== RECORD_STATUS.needsUserVerification) continue
      const latest = latestRecord(records, id)
      const covers = parts.find((part) => part.id === id)?.covers ?? []
      if (latest && changedSince(covers, latest.at)) {
        stalePending.push(id)
        partStatus[id] = DERIVED_STATUS.needsReverify
      }
    }

    // 在飞记录如果不是本进程写的，就是上一次进程断在半路 —— 状态里标成中断。
    const interrupted = new Set()
    for (const [id, status] of Object.entries(partStatus)) {
      if (status !== RECORD_STATUS.running) continue
      const record = records.filter((item) => item.partId === id).pop()
      if (record?.pid && String(record.pid) !== String(processId)) {
        interrupted.add(id)
        partStatus[id] = DERIVED_STATUS.interrupted
      }
    }

    const attempts = {}
    for (const record of records) {
      if (isVerdictStatus(record.status)) continue
      attempts[record.partId] = (attempts[record.partId] ?? 0) + 1
    }

    const allPartsVerified = parts.length > 0 && parts.every((part) => verified.has(part.id))

    // 收尾验收：所有部分都过了之后，还要真的跑一遍项目验收标准，
    // 并把结果交给用户点头。不然「完成」只是记账。
    let acceptanceRun = []
    let acceptanceRunProblem = ''
    try {
      acceptanceRun = parseRecords(raw.acceptanceRun)
    } catch (error) {
      acceptanceRunProblem = reasonOf(error)
    }

    const lastAcceptance = acceptanceRun[acceptanceRun.length - 1]
    // 用户确认过的收尾验收，依据的是前面同轮次那条待确认记录（那里才有 checks / overall）。
    const acceptanceMaterial =
      lastAcceptance?.status === RECORD_STATUS.accepted
        ? [...acceptanceRun]
            .reverse()
            .find(
              (record) =>
                record !== lastAcceptance &&
                record.status === RECORD_STATUS.needsUserVerification &&
                record.attempt === lastAcceptance.attempt,
            )
        : lastAcceptance
    const acceptanceMaterialAt = acceptanceMaterial?.at ?? lastAcceptance?.at ?? ''

    // 旧收尾结果作废：那次重跑之后，任一 AC 检查变过并重批（chg 不早于重跑时间），
    // 或计划 / 整体核对被重新批准（最近一次「批准」晚于那次重跑）。
    // 用严格大于比较「批准时间」是因为首次批准与重跑可能落在同一毫秒：首次批准本来就早于
    // 这次重跑，不能把它当成一次变化。chg 只在检查真的变过时写入，所以可以用 >=。
    const acceptanceStale =
      (lastAcceptance?.status === RECORD_STATUS.needsUserVerification ||
        lastAcceptance?.status === RECORD_STATUS.accepted) &&
      acceptanceMaterialAt !== '' &&
      (checkApprovals.some(
        (entry) => (entry.chg ?? '') !== '' && entry.chg >= acceptanceMaterialAt,
      ) ||
        (lastApprovedAt !== '' && lastApprovedAt > acceptanceMaterialAt) ||
        (verifyApproval?.at ?? '') > acceptanceMaterialAt)

    const acceptanceAccepted =
      lastAcceptance?.status === RECORD_STATUS.accepted && !acceptanceStale
    const acceptancePending =
      lastAcceptance?.status === RECORD_STATUS.needsUserVerification && !acceptanceStale

    const allDone = allPartsVerified && acceptanceAccepted && !verifyPending

    // `acceptance` 是从事实推导出来的阶段、从不落盘。早期版本的单条检查批准会把读出来的
    // 派生阶段随 `...project` 写回文件；读到时按「执行中」处理，是不是待收尾验收由
    // 下面的 allPartsVerified 事实重算 —— 否则旧结果作废后会被这句落盘值卡住，派不动。
    const diskPhase = fields.phase === PHASE.acceptance ? PHASE.executing : fields.phase

    const project = {
      slug,
      ...fields,
      // 阶段在文件里不动，但读出来时按事实呈现：所有部分做完就
      // 显示「待收尾验收」，用户点头之后才算完成。
      // 整体核对批准失效时退回「待批准」；复用既有裁决形态，不新增第五种。
      phase: verifyPending
        ? PHASE.awaitingApproval
        : allDone
          ? diskPhase
          : allPartsVerified && diskPhase === PHASE.executing
            ? PHASE.acceptance
            : diskPhase,
      acceptance,
      legacy,
      pendingCriteria,
      missingClaims,
      verifyMissingClaims,
      verifyPending,
      verifyApproval,
      checkApprovals,
      parts,
      planProblem,
      records,
      recordsProblem,
      acceptanceRun,
      acceptanceRunProblem,
      acceptancePending,
      acceptanceAccepted,
      acceptanceStale,
      stalePending,
      allPartsVerified,
      partStatus,
      interrupted,
      verified,
      attempts,
      allDone,
      acceptanceProblem,
      // 只有「批准 / 驳回 / 计划更新 / 放弃」才算裁决；单条检查批准、契约重钉
      // 都不撤销计划本身的批准状态。
      approved,
    }

    // 「现在等用户做什么」与「收尾走到哪一步」只在这里算一次：展示面读它，
    // 不再各自组合派生字段。见 docs/adr/0005-decision-owned-by-state-machine.md。
    // 注意别碰 project.acceptance —— 那一位是验收标准本身。
    project.decision = openDecision(project)
    project.acceptanceStage = acceptanceStage(project)
    // 命令名也挂在状态上：文本渲染要用（`/manager accept` 这类提示），
    // 以前 format.js 只能靠 `?? 'manager'` 兜底。
    project.commandName = commandName

    return { ok: true, project }
  }

  return { resolveProject, load }
}
