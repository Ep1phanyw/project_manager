/**
 * 给人看的渲染。状态机只管状态，怎么排版给用户看归这里。
 *
 * 「现在等用户做什么」不在这里推导：读 `project.decision`；收尾走到哪一步读
 * `project.acceptanceStage`。两者都由状态机算好（见 ADR-0005），这里只排版。
 */

import { latestCheckedRecord, latestRecord, multiplePendingHint } from './decision.js'
import { DERIVED_STATUS, REVIEW_AXES, STATUS_LABELS, hasReview, normalizeReview } from './records.js'
import { claimsOf, describeCheckForDisplay, missingOverallClaims } from './documents.js'
import { checkResultView } from './checks.js'

/** 一条检查的声明排版（一行一项）：状态、批准材料与命令回话都读这一份。 */
export function formatClaimRows(check) {
  return claimsOf(check).map((claim) => `${claim.label}：${claim.text}`)
}

/**
 * 一条检查结果（已翻成 `checkResultView`）的排版：哪条 AC、过没过、证明范围、原始明细。
 * 状态文本、确认卡与 manager_verify 的结果都走这一份，不各自拼说法。
 */
export function formatCheckView(view, indent = '  ') {
  const lines = [`${indent}${view.id} ${view.stateLabel}`]
  lines.push(`${indent}  ${view.note}`)
  for (const claim of view.claims ?? []) {
    lines.push(`${indent}  ${claim.label}：${claim.text}`)
  }
  const [first, ...rest] = String(view.detail ?? '').split(/\r?\n/)
  if (first) lines.push(`${indent}  明细：${first}`)
  for (const extra of rest) lines.push(`${indent}  ${extra}`)
  return lines
}

/** 一组检查结果的文本材料：每条先自己翻成视图，再交给同一个排版函数。 */
export function formatCheckResults(checks) {
  return (checks ?? [])
    .map((item) => formatCheckView(checkResultView(item)).join('\n'))
    .join('\n')
}

/**
 * 把一组检查连同声明原文摊开给用户看。
 *
 * 计划提交 / 计划批准 / 单条检查批准都用同一份排版：只列命令或只报已批准，
 * 用户就不知道自己点头收下的是什么证明范围。
 */
export function formatApprovalMaterial(
  acceptance,
  {
    title = '这次批准的检查及其声明：',
    note = '同意计划 = 同意每条检查及其声明。',
    verify = null,
  } = {},
) {
  const lines = [title]
  if (verify) {
    lines.push(`  整体核对　｜　检查：${describeCheckForDisplay(verify)}`)
    for (const row of formatClaimRows(verify)) lines.push(`    ${row}`)
  }
  for (const item of acceptance ?? []) {
    lines.push(`  ${item.id}  ${item.text}　｜　检查：${describeCheckForDisplay(item.check)}`)
    for (const row of formatClaimRows(item.check)) lines.push(`    ${row}`)
  }
  if (note) lines.push(note)
  return lines.join('\n')
}

/** 把阻塞报告排版给用户看：卡在哪、试过什么、需要你给什么。 */
export function formatBlockReport(blocked) {
  const lines = []

  for (const item of blocked) {
    lines.push(`卡在：部分 ${item.id}「${item.title}」`)
    lines.push(`情形：${item.condition}`)
    lines.push('试过：')
    for (const record of item.history) {
      const label = STATUS_LABELS[record.status] ?? record.status
      lines.push(`  - 第 ${record.attempt} 次 · ${label}：${record.summary || '（无说明）'}`)
    }
    if (item.need) lines.push(`需要你：${item.need}`)
    lines.push('')
  }

  return lines.join('\n').trim()
}

export const PHASE_LABELS = {
  planning: '规划',
  'awaiting-approval': '待批准',
  executing: '执行',
  acceptance: '待收尾验收',
  abandoned: '已放弃',
}

export const APPROVAL_LABELS = {
  approved: '批准',
  rejected: '驳回',
  revised: '计划更新，需重新批准',
  criteria: '验收标准改过，需重新批准',
  contract: '契约指纹更新',
  migrated: '迁移：覆盖已自动分配',
  abandoned: '放弃',
}

export const PART_LABELS = {
  ...STATUS_LABELS,
  [DERIVED_STATUS.interrupted]: '中断（等你解除）',
  [DERIVED_STATUS.needsReverify]: '按旧检查验过，需重验',
  [DERIVED_STATUS.unverifiedAcceptance]: '验收记录不完整',
}

/** 完成是事实，阶段是文件里的记账：显示时以事实为准。 */
export function phaseLabelOf(project) {
  return project.allDone ? '完成' : (PHASE_LABELS[project.phase] ?? project.phase)
}

/** 每条验收标准被哪些部分覆盖。面板也用这一份，别再各写一份。 */
export function coverageOf(parts) {
  const byCriterion = new Map()
  for (const part of parts ?? []) {
    for (const cover of part.covers ?? []) {
      if (!byCriterion.has(cover)) byCriterion.set(cover, [])
      byCriterion.get(cover).push(part.id)
    }
  }
  return byCriterion
}

/** 证据是可能多行的文本：第一行挂在「证据：」后面，续行缩进对齐。 */
function pushEvidence(lines, evidence) {
  for (const item of evidence ?? []) {
    const [first, ...rest] = String(item).split('\n')
    lines.push(`    证据：${first}`)
    for (const extra of rest) lines.push(`      ${extra}`)
  }
}

export function formatStatus(project) {
  const goal = project.goal
    .split(/\r?\n/)
    .map((line) => `  ${line}`)
    .join('\n')

  // 覆盖关系先算一次：每条标准都用得上，别在 map 里重复算。
  const coverage = coverageOf(project.parts)

  const acceptance = project.acceptance
    .map((item) => {
      const covering = coverage.get(item.id) ?? []
      const by = covering.length > 0 ? covering.join('、') : '无'
      const pending = (project.pendingCriteria ?? []).includes(item.id)
        ? '　｜　待批准（检查或声明刚改过）'
        : ''
      // 「宽容读」那句话由 describeCheckForDisplay 带上，这里不再自己拼一份。
      const claims = formatClaimRows(item.check)
        .map((row) => `\n    ${row}`)
        .join('')
      return `  ${item.id}  ${item.text}　｜　检查：${describeCheckForDisplay(item.check)}　｜　覆盖：${by}${pending}${claims}`
    })
    .join('\n')

  const lines = [
    `项目：${project.name}`,
    `阶段：${phaseLabelOf(project)}`,
    '',
    '目标：',
    goal,
    '',
    '验收标准：',
    acceptance,
  ]

  // 整体核对是项目级命令检查：不占 AC 编号，但命令与声明同样要摊给用户看。
  if (project.verify) {
    lines.push('', '整体核对：', `  检查：${describeCheckForDisplay(project.verify)}`)
    for (const row of formatClaimRows(project.verify)) lines.push(`  ${row}`)
  }

  // 批准前说清「点头 = 收下每条检查及其声明」；这是计划批准材料的一部分。
  if (project.phase === 'awaiting-approval' && project.approved !== true) {
    lines.push('  同意计划 = 同意每条检查及其声明。')
  }

  if (project.verifyPending) {
    lines.push(
      '',
      `整体核对在这次批准之后被改过：当前计划批准已失效 —— 先看上面新的整体核对与声明，再用 /${project.commandName ?? 'manager'} approve 重新批准计划；已有逐条检查的批准不会被重置。`,
    )
  }

  const missingOverall = missingOverallClaims(project.verify)
  if (missingOverall.length > 0) {
    lines.push(
      '',
      `整体核对还缺声明：${missingOverall.join('、')} —— 先在 project.md 的「## 核对」里补写，再用 /${project.commandName ?? 'manager'} approve 重新批准计划。`,
    )
  }

  if ((project.missingClaims ?? []).length > 0) {
    const command = project.commandName ?? 'manager'
    const next = project.verifyPending
      ? `先用 /${command} approve 重新批准计划（只重钉整体核对），之后 AC 检查仍待批准，再用 /${command} approve-criteria 逐条批准`
      : project.approved === true
        ? `再用 /${command} approve-criteria 逐条批准这些检查`
        : `再用 /${command} approve 批准计划（计划会一次收下每条检查及其声明）`
    lines.push(
      '',
      `缺检查声明：${project.missingClaims.join('、')} —— 这些是旧检查，先在 acceptance.md 补写「证明了什么 / 没证明什么 / 请你看什么」；${next}。`,
    )
  }

  if ((project.pendingCriteria ?? []).length > 0) {
    lines.push(
      '',
      `待批准的检查：${project.pendingCriteria.join('、')} —— 先看新声明，再用 /${project.commandName ?? 'manager'} approve-criteria 批准。`,
    )
  }

  if (project.approvals && project.approvals.length > 0) {
    lines.push('', '审批：')
    for (const record of project.approvals) {
      const label = APPROVAL_LABELS[record.kind] ?? record.kind
      const note = record.note ? `：${record.note}` : ''
      lines.push(`  ${record.at}  ${label}${note}`)
    }
  }

  if (project.approvalProblem) {
    lines.push('', `审批记录读不懂：${project.approvalProblem}`)
  }

  if (project.planProblem) {
    lines.push('', `计划读不出来：${project.planProblem}`)
  }

  if (project.recordsProblem) {
    lines.push('', `部分记录读不出来：${project.recordsProblem}`)
  } else if (project.parts && project.parts.length > 0) {
    lines.push('', '部分：')
    for (const part of project.parts) {
      const dependsOn = part.dependsOn.length > 0 ? part.dependsOn.join('、') : '无'
      const status = PART_LABELS[project.partStatus?.[part.id]] ?? '未开始'
      const retries = project.attempts?.[part.id] ?? 0
      lines.push(
        `  ${part.id}  ${part.title}　｜　证据 ${part.evidence}　｜　依赖 ${dependsOn}　｜　${status}　｜　重试 ${retries} 次`,
      )

      // 越界改动是质量衰减的第一个信号：子对话动了不该动的文件。
      const latest = latestRecord(project.records, part.id)
      if (latest?.strayUnchecked) {
        // 「没查成」和「没越界」不是一回事，必须分开说。
        lines.push('    越界：没查成（不是 git 仓库，或 git 跑不起来）')
      } else if (latest?.stray?.length > 0) {
        const note = latest.strayUnreliable ? '（并行期间不可靠，仅供参考）' : ''
        lines.push(`    越界改动：${latest.stray.join('、')}${note}`)
      }

      // 三段审查是子对话报完成时交的质量记录：有才列，且只记录、不参与验收。
      const review = normalizeReview(latest?.review)
      if (hasReview(review)) {
        lines.push('    审查（最近一次，只记录、不参与验收）：')
        for (const axis of REVIEW_AXES) {
          for (const item of review[axis.key]) {
            const [first, ...rest] = String(item).split(/\r?\n/)
            lines.push(`      ${axis.label}：${first}`)
            for (const extra of rest) lines.push(`        ${extra}`)
          }
        }
      }

      // 最近一次带检查的结果：哪条 AC、过没过、当时的声明快照（旧记录标旧）。
      const checked = latestCheckedRecord(project.records, part.id)
      if (checked) {
        lines.push(
          `    最近一次检查（第 ${checked.attempt} 次 · ${PART_LABELS[checked.status] ?? checked.status}）：`,
        )
        for (const item of checked.checks ?? []) {
          for (const row of formatCheckView(checkResultView(item), '      ')) lines.push(row)
        }
      }
    }

    // 旧待确认材料因检查 / 声明改过并重批而作废：说清它已经不是「等你确认」、
    // 也不能再点头，得重新派分验收。
    if ((project.stalePending ?? []).length > 0) {
      lines.push(
        '',
        `旧待确认结果已作废：${project.stalePending.join('、')} 覆盖的检查或声明后来改过并重新批准了 —— 旧的待确认材料不能再点头，重新派分并验收后才能算完成。`,
      )
    }
  }

  // 部分做完不等于项目交付：收尾验收是唯一一次整体验证，必须露在状态里。
  const stage = project.acceptanceStage ?? { state: 'none' }
  if (stage.state !== 'none') {
    lines.push('', '收尾验收：')

    if (stage.state === 'pending-confirmation') {
      lines.push('  跑过了，结果在等你确认：')
      lines.push(`    摘要：${stage.summary}`)
      pushEvidence(lines, stage.evidence)
      if ((project.missingClaims ?? []).length > 0) {
        lines.push(
          `    这些标准还是缺声明的旧检查：${project.missingClaims.join('、')} —— 不能按旧结果确认；先补写声明再用 /${project.commandName ?? 'manager'} approve-criteria 逐条批准，然后重新跑一遍收尾验收。`,
        )
      }
      lines.push(`  /${project.commandName ?? 'manager'} accept 确认，或 decline <理由> 打回。`)
    } else if (stage.state === 'returned') {
      lines.push(`  上一轮被打回了：${stage.reason}`)
      lines.push('  改完再跑一遍验收标准，用 manager_accept 重新记录。')
    } else if (stage.state === 'done') {
      lines.push('  已确认 —— 项目完成。')
      if (stage.summary) lines.push(`    摘要：${stage.summary}`)
      pushEvidence(lines, stage.evidence)
    } else {
      if (stage.stale === true) {
        lines.push(
          '  上一轮收尾验收的旧结果已作废：那次重跑之后有检查或声明改过并重新批准了（或计划被重新批准），旧结果不能再确认。',
        )
        lines.push('  重新跑一遍上面的验收标准，用 manager_accept 记下新结果，再由你确认。')
      } else {
        lines.push('  所有部分都验收通过了，但项目还没交付 —— 现在真的跑一遍上面的验收标准。')
        lines.push('  跑完用 manager_accept 记录结果，再由你确认。')
      }
    }

    // 收尾卡 / 状态都带齐当时重跑的 AC 检查与整体核对的声明快照。
    if ((stage.checks ?? []).length > 0) {
      lines.push(
        `    最近一次收尾验收重跑的检查与当时声明${stage.stale === true ? '（旧结果，已作废，仅作历史）' : ''}：`,
      )
      for (const item of stage.checks) {
        for (const row of formatCheckView(item, '      ')) lines.push(row)
      }
    }
    if (stage.overall) {
      lines.push(
        `    整体核对（项目级命令检查，不占 AC 编号）${stage.stale === true ? '（旧结果，已作废，仅作历史）' : ''}：`,
      )
      for (const row of formatCheckView(stage.overall, '      ')) lines.push(row)
    }
  }

  // 等用户的那一件事：由状态机判定，这里只排版。
  const decision = project.decision ?? { kind: null }

  if (decision.kind === 'confirm-part') {
    // 多个部分同时待确认时逐条列出：每条都带自己的摘要与证据，不替用户挑一个。
    const candidates = decision.candidates ?? [decision]
    lines.push('', '待你确认：')
    for (const item of candidates) {
      lines.push(`  ${item.partId}「${item.title}」`)
      lines.push(`    摘要：${item.summary}`)
      pushEvidence(lines, item.evidence)
      if ((item.missingClaims ?? []).length > 0) {
        lines.push(
          `    这块活覆盖的 ${item.missingClaims.join('、')} 还是缺声明的旧检查：不能按旧材料确认；先补写声明再用 /${project.commandName ?? 'manager'} approve-criteria 逐条批准，然后重新派分并验收它。`,
        )
      }
      if ((item.checks ?? []).length > 0) {
        lines.push('    当时检查的结果与声明：')
        for (const view of item.checks) {
          for (const row of formatCheckView(view, '      ')) lines.push(row)
        }
      }
    }
    if (candidates.length > 1) {
      // 提示句由状态机给（lib/decision.js）：命令名与「先处理哪个」都只有那一份，
      // 这里只印，不另造一句 —— 两处文案漂移过，修起来比读起来贵。
      lines.push(
        `  ${multiplePendingHint(
          candidates.map((item) => item.partId),
          project.commandName,
        )}`,
      )
    }
  } else if (decision.kind === 'unblock') {
    lines.push('', '待你处理：')
    for (const item of decision.candidates ?? []) {
      const what = item.status === DERIVED_STATUS.interrupted ? '上一次派分断在半路' : '阻塞'
      lines.push(`  ${item.partId}「${item.title}」：${what}`)
      if (item.need) lines.push(`    需要你：${item.need}`)
    }
    lines.push(`  用 /${project.commandName ?? 'manager'} resolve <说明> 解除之后再派。`)
  }

  return lines.join('\n')
}
