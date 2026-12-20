/**
 * 项目面板的视图模型 —— 纯函数：解析后的项目状态进，JSON 出。
 *
 * 这是面板唯一的「新接缝」：路由只做参数校验与序列化，浏览器半只负责画。
 * 「现在等用户做什么」与「收尾走到哪一步」由状态机算好（`project.decision` /
 * `project.acceptanceStage`），这里只翻成面板要的形状，不重新判断任何一条规则 ——
 * 见 ADR-0004 与 ADR-0005。
 */

import { latestCheckedRecord, latestRecord } from './decision.js'
import { APPROVAL_LABELS, PART_LABELS, coverageOf, phaseLabelOf } from './format.js'
import { normalizeReview } from './records.js'
import { claimsOf, describeCheckForDisplay, overallCheckView } from './documents.js'
import { checkResultView } from './checks.js'

export function projectDetail(project, { updatedAt = null } = {}) {
  const coverage = coverageOf(project.parts)
  const records = project.records ?? []

  const criteria = (project.acceptance ?? []).map((item) => ({
    id: item.id,
    text: item.text,
    // 宽容读的说明由 describeCheckForDisplay 带上，展示面不再自己拼。
    check: describeCheckForDisplay(item.check),
    // 检查声明原文：旧检查没有声明时 claimsOf 会带上「（旧检查）」的标记。
    claims: claimsOf(item.check),
    covering: coverage.get(item.id) ?? [],
    pendingApproval: (project.pendingCriteria ?? []).includes(item.id),
  }))

  const parts = (project.parts ?? []).map((part) => {
    const latest = latestRecord(records, part.id)
    const checked = latestCheckedRecord(records, part.id)
    const stale = (project.stalePending ?? []).includes(part.id)
    return {
      id: part.id,
      title: part.title,
      evidence: part.evidence,
      files: part.files ?? [],
      dependsOn: part.dependsOn ?? [],
      status: project.partStatus?.[part.id] ?? '',
      statusLabel: PART_LABELS[project.partStatus?.[part.id]] ?? '未开始',
      // 旧待确认材料被检查 / 声明改动作废：面板据此说清它不能再点头。
      stale,
      attempts: project.attempts?.[part.id] ?? 0,
      stray: latest?.stray ?? [],
      strayUnreliable: latest?.strayUnreliable === true,
      strayUnchecked: latest?.strayUnchecked === true,
      // 最近一条记录的三段审查：面板只负责画，判定与整理都在这里。
      review: normalizeReview(latest?.review),
      // 最近一次带检查的结果：哪条 AC、过没过、当时的声明快照（旧记录标旧）。
      latestCheck: checked
        ? {
            attempt: checked.attempt,
            at: checked.at,
            status: checked.status,
            statusLabel: PART_LABELS[checked.status] ?? checked.status,
            checks: (checked.checks ?? []).map(checkResultView),
          }
        : null,
    }
  })

  const problems = {}
  if (project.legacy) problems.legacy = '旧格式项目：只能看，要动先迁移'
  if (project.acceptanceProblem) problems.acceptance = project.acceptanceProblem
  if (project.planProblem) problems.plan = project.planProblem
  if (project.recordsProblem) problems.records = project.recordsProblem
  if (project.acceptanceRunProblem) problems.acceptanceRun = project.acceptanceRunProblem
  if (project.approvalProblem) problems.approvals = project.approvalProblem

  const retiredCriteria = (project.acceptanceIds ?? [])
    .filter((entry) => entry.retired)
    .map((entry) => entry.id)

  return {
    ok: true,
    updatedAt,
    project: {
      slug: project.slug,
      name: project.name,
      goal: project.goal,
      phase: project.phase,
      // 完成是「全部部分通过 + 收尾验收被确认」，读时按事实显示。
      phaseLabel: phaseLabelOf(project),
      approved: project.approved === true,
      legacy: project.legacy === true,
      missingClaims: project.missingClaims ?? [],
      // 检查 / 声明改过并重批后作废的待确认部分与收尾结果：面板据此解释为什么确认卡没了。
      stalePending: project.stalePending ?? [],
      acceptanceStale: project.acceptanceStale === true,
      // 整体核对欠声明 / 批准失效：面板标准区据此标「旧检查 / 要重新批准计划」。
      verifyPending: project.verifyPending === true,
      verifyMissingClaims: project.verifyMissingClaims === true,
    },
    criteria,
    // 整体核对命令与声明：和验收标准并列显示，但不混进 AC 列表、不占编号。
    overallCheck: overallCheckView(project.verify),
    retiredCriteria,
    parts,
    approvals: (project.approvals ?? []).map((record) => ({
      at: record.at,
      kind: record.kind,
      kindLabel: APPROVAL_LABELS[record.kind] ?? record.kind,
      note: record.note ?? '',
    })),
    // 面板唯一要回答「现在能点什么」的地方；判定不在这里。
    decision: project.decision ?? { kind: null },
    acceptanceStage: project.acceptanceStage ?? { state: 'none' },
    problems,
  }
}
