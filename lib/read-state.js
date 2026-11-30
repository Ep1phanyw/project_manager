/**
 * 只读路径：把一个项目解析成「它现在是什么样」。
 *
 * 只需要 store（外加命令名、证据类型、进程号三个配置项）；派分、执行检查、快照、
 * 写日志一概不碰 —— 所以只看不动的调用方（项目面板）不该为此装配一个状态机。
 *
 * 返回值形状固定：要么 `{ ok: true, project }`，要么 `{ ok: false, problem }`。
 */

import { acceptanceStage, openDecision } from './decision.js'
import {
  FORMAT_VERSION,
  acceptanceFingerprint,
  checkFingerprint,
  parseAcceptance,
  parseLegacyAcceptance,
  parsePlan,
  parseProject,
} from './documents.js'
import { PHASE } from './phases.js'
import { EVIDENCE_TYPES } from './plan-rules.js'
import { RECORD_STATUS, isVerdictStatus, parseRecords } from './records.js'
import { listOf, reasonOf, slugOf, trimmedText } from './text.js'

const BAD_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/** 项目名的合法性：读状态先要能认出一个名字。 */
export function checkName(name) {
  if (!name) return '项目名不能为空'
  if (/[\r\n]/.test(name)) return '项目名不能包含换行'
  if (BAD_NAME_CHARS.test(name)) {
    return `项目名不能包含 \\ / : * ? " < > | 这些字符：「${name}」`
  }
  if (name === '.' || name === '..') return `项目名不能是「${name}」`
  if (RESERVED_NAME.test(name)) return `「${name}」是系统保留名，不能当目录名`
  return ''
}


export function latestFor(records, partId) {
  return records.filter((record) => record.partId === partId).pop()
}

/**
 * ── 前置条件：每一句都只在这里写一次 ──────────────────────────────
 *
 * 这些判断被五个入口共用，但**没有**合成一个闸门：各入口查的子集与顺序是有意不同的
 * （报阻塞不查契约、收尾不查记录与批准、派分先查验收标准再查批准）。
 * 顺序不同意味着「两种损坏同时存在时先报哪一条」不同 —— 改动它会改变用户看到的
 * 第一句话，所以 test/gate.test.js 逐格钉住了文案与顺序。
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
 * 一个部分的定义指纹。
 *
 * 改计划时只有指纹没变的部分才沿用旧记录 —— 否则一条旧的「验收通过」
 * 会冒充新定义的完成。文件和依赖的顺序不算变化。
 */
export function fingerprint(part) {
  return JSON.stringify([
    part.id,
    part.title,
    part.origin,
    [...part.files].sort(),
    [...part.dependsOn].sort(),
    part.evidence,
    [...part.covers].sort(),
  ])
}

export const REPORT_STATUSES = [
  RECORD_STATUS.done,
  RECORD_STATUS.needsUserVerification,
  RECORD_STATUS.blocked,
]

/** 验收结论 → 写进记录的状态。 */
/** ADR-0001：阻塞只在这三种情形成立，别的一律不认。 */
export const BLOCK_CONDITIONS = {
  repeatedFailure: 'repeated-failure',
  missingUserInput: 'missing-user-input',
  criteriaChange: 'criteria-change',
}

export const CONDITION_LABELS = {
  'repeated-failure': '同一部分连续两次验收失败且原因未变',
  'missing-user-input': '缺少只有用户能提供的东西',
  'criteria-change': '需要改动验收标准本身',
}

export function checkReport(report, part, project) {
  if (!report || typeof report !== 'object') return '回报不是一个对象'

  const status = trimmedText(report.status)
  if (!REPORT_STATUSES.includes(status)) {
    return `回报里的状态「${status}」不认识；只接受 ${REPORT_STATUSES.join(' / ')}`
  }
  if (!trimmedText(report.summary)) return '回报缺摘要'

  const evidence = listOf(report.evidence)
  if (evidence.length === 0) {
    return '回报里没有证据：每条回报都要带证据清单，即使这一部分没做成'
  }

  if (status === RECORD_STATUS.done) {
    // 证据类型不是装饰：报完成时至少要有一条证据真是这个类型。
    const typed = evidence.some((item) => matchesEvidenceType(item, part.evidence))
    if (!typed) {
      return `判为完成，但没有一条证据是这部分要求的 ${part.evidence} 类型；证据要写成「${part.evidence}：<具体内容>」`
    }
  }

  if (status === RECORD_STATUS.blocked) {
    const condition = trimmedText(report.blockedCondition)
    if (!Object.hasOwn(CONDITION_LABELS, condition)) {
      return `判为阻塞，但没说清是哪种情形；只接受 ${Object.keys(CONDITION_LABELS).join(' / ')}`
    }
    if (!trimmedText(report.blockedReason)) {
      return '判为阻塞却没说清卡在哪：要说清需要用户提供什么'
    }
    if (
      condition === BLOCK_CONDITIONS.repeatedFailure &&
      !repeatFailureReason(project.records, part.id)
    ) {
      return '声称连续两次同样的失败，但记录里对不上：这个情形由插件自己判定'
    }
  }

  return ''
}

/** 同一部分最近两次验收失败且理由一样时，返回那个理由。 */
/**
 * 「同样的失败」指的是同一条标准、同样没过 —— 不是模型把理由写得一样。
 * 有检查就用未通过的集合 + 各自的明细比较；旧记录没有检查时退回比较摘要。
 * 明细里带着输出尾巴，所以同一条标准换了个错法，不会算成「同样的失败」。
 */
export function failureKeyOf(record) {
  const failed = (record.checks ?? []).filter((item) => !item.ok)
  if (failed.length > 0) {
    return failed
      .map((item) => `${item.id}｜${String(item.detail ?? '').trim()}`)
      .sort()
      .join('\n')
  }
  return record.summary
}

export function repeatFailureReason(records, partId) {
  const failures = records.filter(
    (record) => record.partId === partId && record.status === RECORD_STATUS.returned,
  )
  if (failures.length < 2) return ''

  const last = failures[failures.length - 1]
  const before = failures[failures.length - 2]
  const key = failureKeyOf(last)
  return key !== '' && key === failureKeyOf(before) ? key : ''
}

/** 验收记录的默认说明：结论必须能一眼看出卡在哪条标准上。 */
export function summaryOf(status, { checks, failures, judgements }) {
  if (status === RECORD_STATUS.returned) {
    return `未通过：${failures.map((item) => item.id).join('、')}`
  }
  if (status === RECORD_STATUS.needsUserVerification) {
    return `检查全过，待你确认：${judgements.map((item) => item.id).join('、')}`
  }
  return `检查全过：${checks.map((item) => item.id).join('、')}`
}

export function checkReason(value, what) {
  if (!value) return `${what}要给理由：没有理由的记录等于没留下信息`
  if (/[\r\n]/.test(value)) return `${what}理由不能包含换行：那会把记录写坏`
  return ''
}

/**
 * 一条 accepted 记录只有前面紧挨着同部分、同轮次、带证据的 done 记录时才算数。
 * 这样手写一行「- 状态：accepted」绕不过验收 —— 它得连同前置的候选完成一起伪造。
 */
export function verifiedParts(records) {
  const verified = new Set()
  const last = new Map()

  for (const record of records) {
    const previous = last.get(record.partId)

    if (record.status === RECORD_STATUS.returned || record.status === RECORD_STATUS.declined) {
      verified.delete(record.partId)
    } else if (record.status === RECORD_STATUS.resolved) {
      verified.delete(record.partId)
    } else if (record.status === RECORD_STATUS.accepted) {
      const stands =
        previous !== undefined &&
        previous.status === RECORD_STATUS.done &&
        previous.attempt === record.attempt &&
        previous.evidence.length > 0

      if (stands) verified.add(record.partId)
      else verified.delete(record.partId)
    } else if (record.status === RECORD_STATUS.confirmed) {
      const stands =
        previous !== undefined &&
        previous.status === RECORD_STATUS.needsUserVerification &&
        previous.attempt === record.attempt &&
        previous.evidence.length > 0

      if (stands) verified.add(record.partId)
      else verified.delete(record.partId)
    }

    last.set(record.partId, record)
  }

  return verified
}

export function matchesEvidenceType(item, type) {
  return new RegExp(`^${type}\\s*[：:]`, 'i').test(item)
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
    const verified = verifiedParts(records)
    for (const [id, status] of Object.entries(partStatus)) {
      if (status === RECORD_STATUS.accepted && !verified.has(id)) {
        partStatus[id] = 'unverified-acceptance'
      }
    }

    // 哪些标准的「检查」还没被批准：没有「## 标准」一节的旧项目按全部已批准读。
    const checkApprovals = fields.checkApprovals ?? []
    const approvedChecks = new Map(checkApprovals.map((entry) => [entry.id, entry]))
    const pendingCriteria =
      checkApprovals.length === 0
        ? []
        : acceptance
            .filter((item) => approvedChecks.get(item.id)?.hash !== checkFingerprint(item.check))
            .map((item) => item.id)

    // 按旧检查验收过的部分：它覆盖的标准在那次验收之后又被批准过 —— 得重验。
    const acceptedAt = new Map()
    for (const record of records) {
      if (record.status === RECORD_STATUS.accepted) acceptedAt.set(record.partId, record.at)
    }
    for (const [id, status] of Object.entries(partStatus)) {
      if (status !== RECORD_STATUS.accepted) continue
      const when = acceptedAt.get(id) ?? ''
      const covers = parts.find((part) => part.id === id)?.covers ?? []
      if (
        covers.some((cover) => {
          const changed = approvedChecks.get(cover)?.chg ?? ''
          return changed !== '' && changed >= when
        })
      ) {
        verified.delete(id)
        partStatus[id] = 'needs-reverify'
      }
    }

    // 在飞记录如果不是本进程写的，就是上一次进程断在半路 —— 状态里标成中断。
    const interrupted = new Set()
    for (const [id, status] of Object.entries(partStatus)) {
      if (status !== RECORD_STATUS.running) continue
      const record = records.filter((item) => item.partId === id).pop()
      if (record?.pid && String(record.pid) !== String(processId)) {
        interrupted.add(id)
        partStatus[id] = 'interrupted'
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
    const acceptanceAccepted = lastAcceptance?.status === RECORD_STATUS.accepted
    const acceptancePending = lastAcceptance?.status === RECORD_STATUS.needsUserVerification
    const allDone = allPartsVerified && acceptanceAccepted

    const last = fields.approvals[fields.approvals.length - 1]

    // 单条检查批准、契约指纹更新这类记录不改变「计划是否被批准」。
    const DECISIVE = new Set(['approved', 'rejected', 'revised', 'abandoned'])
    const lastDecisive = [...fields.approvals].reverse().find((entry) => DECISIVE.has(entry.kind))

    const project = {
      slug,
      ...fields,
      // 阶段在文件里不动，但读出来时按事实呈现：所有部分做完就
      // 显示「待收尾验收」，用户点头之后才算完成。
      phase: allDone
        ? fields.phase
        : allPartsVerified && fields.phase === PHASE.executing
          ? PHASE.acceptance
          : fields.phase,
      acceptance,
      legacy,
      pendingCriteria,
      checkApprovals,
      parts,
      planProblem,
      records,
      recordsProblem,
      acceptanceRun,
      acceptanceRunProblem,
      acceptancePending,
      acceptanceAccepted,
      allPartsVerified,
      partStatus,
      interrupted,
      verified,
      attempts,
      allDone,
      acceptanceProblem,
      // 只有「批准 / 驳回 / 计划更新 / 放弃」才算裁决；单条检查批准、契约重钉
      // 都不撤销计划本身的批准状态。
      approved: lastDecisive?.kind === 'approved',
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
