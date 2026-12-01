/**
 * 回报与理由的规则：子对话报了完成/待确认/阻塞，算不算数；用户给的理由合不合法。
 *
 * 这些是**动作侧**的规则（派分回来要判、打回要留理由），不属于读路径；
 * 单独一个模块，读路径就不必替它们背锅。
 */

import { RECORD_STATUS } from './records.js'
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
