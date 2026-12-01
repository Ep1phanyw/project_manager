/**
 * 回报与理由的规则：子对话报了完成/待确认/阻塞，算不算数；用户给的理由合不合法。
 *
 * 这些是**动作侧**的规则（派分回来要判、打回要留理由），不属于读路径；
 * 单独一个模块，读路径就不必替它们背锅。
 */

import { RECORD_STATUS, REVIEW_AXES } from './records.js'
import { listOf, trimmedText } from './text.js'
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

/**
 * 契约里允许的那三个值，顺序即报错文案里的顺序。
 *
 * 工具 schema（模型看到的 enum）与两侧校验都从这里取。以前 schema 取的是
 * `Object.keys(BLOCK_CONDITIONS)` —— 发出去的是 `missingUserInput` 这种驼峰键，
 * 而校验只认 `missing-user-input`：模型照着 schema 填，就会被判「没说清是哪种情形」。
 */
export const BLOCK_CONDITION_VALUES = Object.freeze(Object.values(BLOCK_CONDITIONS))

/** 三个情形给人看的话。键就是上面的值，只写一次。 */
export const CONDITION_LABELS = Object.freeze({
  [BLOCK_CONDITIONS.repeatedFailure]: '同一部分连续两次验收失败且原因未变',
  [BLOCK_CONDITIONS.missingUserInput]: '缺少只有用户能提供的东西',
  [BLOCK_CONDITIONS.criteriaChange]: '需要改动验收标准本身',
})

/**
 * 一条审查要能顺着去核：至少带一个文件路径（含扩展名），或「文件:行」。
 *
 * 只认带扩展名的路径，是为了不把 "and/or"、"v0.5.0" 这类文本当成文件 ——
 * 这条规则宁可漏认出没有扩展名的文件，也不让一句空话混过去。
 */
const FILE_LOCATION = /(?:^|[^\w/\\@.-])(?:[\w@.-]+[\\/])*[\w@.-]+\.[A-Za-z][A-Za-z0-9]{1,7}(?::\d+(?:-\d+)?)?/

/**
 * 架构轴的两条固定前缀：「接口：」是开工前写的接口草案（谁在调、入参 / 返回 / 错误 / 顺序），
 * 「接口变化：」是收工时对接口变深 / 变浅 / 没变的回答。
 *
 * 它们是回报协议的一部分，但只约束 `status: done`，且不改变落盘格式 ——
 * 仍旧是 `parts.md` 里 `### 审查` 的一行。派分提示词（`lib/project-state.js` 的
 * `buildPrompt`）与这里共用同一对常量，改前缀只改这一处。
 */
export const INTERFACE_DRAFT_PREFIX = '接口：'
export const INTERFACE_CHANGE_PREFIX = '接口变化：'

/**
 * 接口先讲清：完成回报的架构轴必须各有一条以这两个前缀开头的条目。
 *
 * 两条都缺时一起说，免得子对话来回两轮才补齐。空串表示合规；
 * 否则返回一句给人看的理由。
 */
function interfaceProblem(review) {
  const architecture = listOf(review.architecture)
  const missing = []
  if (!architecture.some((item) => item.startsWith(INTERFACE_DRAFT_PREFIX))) {
    missing.push(
      `开工前没写以「${INTERFACE_DRAFT_PREFIX}」开头的接口草案（谁在调、入参 / 返回 / 错误 / 顺序）`,
    )
  }
  if (!architecture.some((item) => item.startsWith(INTERFACE_CHANGE_PREFIX))) {
    missing.push(
      `收工时没写以「${INTERFACE_CHANGE_PREFIX}」开头的回答（接口变深 / 变浅 / 没变，并给理由）`,
    )
  }
  if (missing.length === 0) return ''
  return `判为完成，但架构轴缺了「接口先讲清」：${missing.join('；')}。两条都要带文件位置`
}

/**
 * 三段审查的合规性：`status: done` 时必填，三段都要有，每条都要写文件位置。
 *
 * 它**不是证据**：只回答「这份回报合不合规」。审查写得多严重都不影响
 * `manager_verify` 的结论，也不顶替 `part.evidence` 的类型检查。
 * 空串表示合规；否则返回一句给人看的理由。
 */
export function reviewProblem(review) {
  if (!review || typeof review !== 'object' || Array.isArray(review)) {
    return '判为完成，但没有交三段审查（review）；报完成必须同时交架构 / 标准 / 规格三段，每条都要带文件位置'
  }

  for (const axis of REVIEW_AXES) {
    const items = listOf(review[axis.key])
    if (items.length === 0) {
      return `判为完成，但审查缺了「${axis.label}」这一轴：架构 / 标准 / 规格三段都要写，不涉及代码也写一句「无」并带上文件位置`
    }

    const bad = items.find((item) => !FILE_LOCATION.test(item))
    if (bad) {
      return `判为完成，但审查的「${axis.label}」里有一条没写文件位置：「${
        bad.split(/\r?\n/)[0]
      }」；每条都要带文件路径或「文件:行」`
    }
  }

  // 架构轴只在「三段齐全、每条都有位置」之后再问接口：先补形状，再补内容。
  return interfaceProblem(review)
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

    // 报「完成」必须交三段审查：架构 / 标准 / 规格，每条带文件位置。
    // 缺段或写不清位置算回报不合规，可以重试；它不是证据，不影响验收判定。
    const reviewReason = reviewProblem(report.review)
    if (reviewReason) return reviewReason
  }

  if (status === RECORD_STATUS.blocked) {
    const condition = trimmedText(report.blockedCondition)
    if (!BLOCK_CONDITION_VALUES.includes(condition)) {
      return `判为阻塞，但没说清是哪种情形；只接受 ${BLOCK_CONDITION_VALUES.join(' / ')}`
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

export function matchesEvidenceType(item, type) {
  return new RegExp(`^${type}\\s*[：:]`, 'i').test(item)
}
