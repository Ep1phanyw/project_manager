import { test } from 'node:test'
import assert from 'node:assert/strict'

import { projectDetail } from '../lib/panel-data.js'
import { createProjectState } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'
import { checked, judged, overallCheck } from './fixtures.js'
import { REVIEW, manualClock, writeRecords } from './world.js'

function approvedProject(report = null) {
  const store = memoryStore()
  const state = createProjectState({
    store,
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => ({ ok: true, report }),
  })
  state.startProject({ name: 'demo', goal: '把登录流程做出来', acceptance: checked(['能登录']) })
  state.submitPlan({
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  state.approvePlan({ by: 'user' })
  const { project } = state.status()
  return { state, project }
}

test('详情把头部、标准、部分与审批翻成面板要的形状', () => {
  const { project } = approvedProject()

  const detail = projectDetail(project, { updatedAt: '2026-01-01T00:00:00.000Z' })

  assert.equal(detail.ok, true)
  assert.equal(detail.updatedAt, '2026-01-01T00:00:00.000Z')
  assert.deepEqual(
    [detail.project.name, detail.project.phase, detail.project.phaseLabel, detail.project.approved],
    ['demo', 'executing', '执行', true],
  )
  assert.deepEqual(detail.criteria, [
    {
      id: 'AC-1',
      text: '能登录',
      check: '命令 check',
      claims: [
        {
          key: 'proves',
          label: '证明了什么',
          text: '命令 check 的退出码是 0（本次假执行器固定通过）',
          missing: false,
        },
        {
          key: 'notProves',
          label: '没证明什么',
          text: '没有覆盖命令 check 之外的其它行为',
          missing: false,
        },
      ],
      covering: ['P1'],
      pendingApproval: false,
    },
  ])
  assert.deepEqual(
    detail.parts.map((part) => [part.id, part.title, part.evidence, part.statusLabel, part.attempts]),
    [['P1', '做登录页', 'test', '未开始', 0]],
  )
  assert.equal(detail.approvals.length, 1)
  assert.equal(detail.approvals[0].kind, 'approved')
  assert.equal(detail.approvals[0].kindLabel, '批准')
  // 裁决与收尾进度由状态机算好：面板只让它过去，不自己推导。
  assert.deepEqual(detail.decision, { kind: null, alsoWaiting: 0 })
  assert.deepEqual(detail.acceptanceStage, { state: 'none' })
})

test('待确认的部分出现在裁决里，带摘要与证据原文', async () => {
  const { state } = approvedProject({
    status: 'needs-user-verification',
    summary: '界面做完了，请看眼',
    evidence: ['截图见 docs/a.png', '第二行'],
  })

  await state.dispatchNext({})
  const { project } = state.status()

  const detail = projectDetail(project)

  assert.deepEqual(
    [
      detail.decision.kind,
      detail.decision.partId,
      detail.decision.title,
      detail.decision.summary,
      detail.decision.evidence,
    ],
    ['confirm-part', 'P1', '做登录页', '界面做完了，请看眼', ['截图见 docs/a.png', '第二行']],
  )
  assert.deepEqual(detail.decision.actions.yes, { action: 'confirmPart', partId: 'P1' })
  assert.deepEqual(detail.decision.actions.no, {
    action: 'declinePart',
    partId: 'P1',
    requiresReason: true,
  })
})

test('多个部分同时待确认：详情把裁决的候选列表原样带出去，不合并成一句问题', () => {
  const store = memoryStore()
  const state = createProjectState({ store, runCommand: () => ({ code: 0, output: 'ok' }) })
  state.startProject({ name: 'demo', goal: '把登录流程做出来', acceptance: checked(['能登录']) })
  state.submitPlan({
    parts: [
      { title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '写文档', files: ['docs/a.md'], evidence: 'artifact', covers: ['AC-1'] },
    ],
  })
  state.approvePlan({ by: 'user' })
  writeRecords(store, [
    { partId: 'P1', status: 'needs-user-verification', summary: '看眼 P1', evidence: ['docs/1.png'] },
    { partId: 'P2', status: 'needs-user-verification', summary: '看眼 P2', evidence: ['docs/2.png'] },
  ])
  const { project } = state.status()

  const detail = projectDetail(project)

  assert.equal(detail.decision.kind, 'confirm-part')
  assert.deepEqual(
    detail.decision.candidates.map((item) => [item.partId, item.title, item.summary, item.evidence]),
    [
      ['P1', '做登录页', '看眼 P1', ['docs/1.png']],
      ['P2', '写文档', '看眼 P2', ['docs/2.png']],
    ],
  )
  assert.equal(detail.decision.problem, undefined)
})

test('收尾验收的五种进度由状态机算好，面板原样带出去', () => {
  const { project } = approvedProject()

  const stages = [
    { state: 'none' },
    { state: 'needs-run' },
    { state: 'pending-confirmation', summary: '整体跑过了', evidence: ['node test/run.js 通过'] },
    { state: 'returned', reason: '整体检查没过' },
    { state: 'done', summary: '整体跑过了', evidence: [] },
  ]

  for (const stage of stages) {
    assert.deepEqual(projectDetail({ ...project, acceptanceStage: stage }).acceptanceStage, stage)
  }

  // 缺字段时给一个安全默认值，而不是把 undefined 送到浏览器。
  assert.deepEqual(projectDetail({ ...project, acceptanceStage: undefined }).acceptanceStage, {
    state: 'none',
  })
})

test('越界改动、退役编号、读不懂的问题都如实交给面板', () => {
  const { project } = approvedProject()

  const detail = projectDetail({
    ...project,
    acceptanceIds: [
      { id: 'AC-1', retired: false },
      { id: 'AC-2', retired: true },
    ],
    partStatus: { P1: 'accepted' },
    attempts: { P1: 2 },
    records: [
      { partId: 'P1', status: 'accepted', summary: '好了', evidence: ['ok'], stray: ['src/other.js'], strayUnreliable: true },
    ],
    planProblem: '',
    recordsProblem: '第 3 行读不懂',
    acceptanceRunProblem: '第 1 行读不懂',
    acceptanceProblem: '验收标准在这次批准之后被改过',
    legacy: true,
  })

  assert.deepEqual(detail.retiredCriteria, ['AC-2'])
  assert.deepEqual(detail.parts[0].stray, ['src/other.js'])
  assert.equal(detail.parts[0].strayUnreliable, true)
  assert.equal(detail.parts[0].strayUnchecked, false)
  assert.equal(detail.parts[0].attempts, 2)
  assert.deepEqual(detail.problems, {
    legacy: '旧格式项目：只能看，要动先迁移',
    acceptance: '验收标准在这次批准之后被改过',
    records: '第 3 行读不懂',
    acceptanceRun: '第 1 行读不懂',
  })
})

test('待批准检查的标准会被标出来，而不是当成已批准', () => {
  const store = memoryStore()
  const state = createProjectState({ store, runCommand: () => ({ code: 0, output: 'ok' }) })
  state.startProject({
    name: 'demo',
    goal: '做点事',
    acceptance: [checked(['能登录'])[0], judged(['界面顺眼'])[0]],
  })
  state.submitPlan({ parts: [{ title: '做', files: ['a.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] }] })
  // 直接构造：只有 AC-1 的检查被批准过。
  const { project } = state.status()

  const detail = projectDetail({
    ...project,
    checkApprovals: [{ id: 'AC-1', hash: 'x' }],
    pendingCriteria: ['AC-2'],
  })

  assert.deepEqual(
    detail.criteria.map((item) => [item.id, item.pendingApproval]),
    [
      ['AC-1', false],
      ['AC-2', true],
    ],
  )
})

// ── 审查：最近一条记录的三段 ────────────────────────────────

test('详情带上「更多操作」要用的两个字段：每条检查是否待批准、项目是否旧格式', () => {
  const { project } = approvedProject()

  const detail = projectDetail({ ...project, pendingCriteria: ['AC-1'], legacy: true })

  assert.deepEqual(
    detail.criteria.map((item) => [item.id, item.pendingApproval]),
    [['AC-1', true]],
  )
  assert.equal(detail.project.legacy, true)
})

test('部分详情带上最近一条记录的三段审查', async () => {
  const { state } = approvedProject({
    status: 'done',
    summary: '做完了',
    evidence: ['test：全绿'],
    review: REVIEW,
  })

  await state.dispatchNext({})
  const { project } = state.status()

  const detail = projectDetail(project)

  assert.deepEqual(detail.parts[0].review, REVIEW)
})

test('没有审查（老记录）时给三轴空数组，而不是 undefined', () => {
  const { project } = approvedProject()

  const detail = projectDetail({
    ...project,
    records: [
      { partId: 'P1', status: 'done', summary: '做完了', evidence: ['test：全绿'] },
    ],
  })

  assert.deepEqual(detail.parts[0].review, { architecture: [], standards: [], spec: [] })
})

// ── 检查声明进入面板：标准区与计划批准卡 ─────────────────────

test('面板标准区带声明原文；待批准计划卡摊开每条检查与声明', () => {
  const store = memoryStore()
  const state = createProjectState({
    store,
    runCommand: () => ({ code: 0, output: 'ok' }),
  })
  state.startProject({
    name: 'demo',
    goal: '把登录流程做出来',
    acceptance: [checked(['能登录'])[0], judged(['界面顺眼'])[0]],
  })
  state.submitPlan({
    parts: [{ title: '做', files: ['a.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] }],
  })

  const { project } = state.status()
  const detail = projectDetail(project)

  assert.deepEqual(
    detail.criteria.map((item) => [item.id, item.claims.map((claim) => claim.label)]),
    [
      ['AC-1', ['证明了什么', '没证明什么']],
      ['AC-2', ['请你看什么']],
    ],
  )
  assert.equal(detail.criteria[0].claims[0].text, '命令 check 的退出码是 0（本次假执行器固定通过）')
  assert.equal(detail.criteria[1].claims[0].text, '请用户亲眼确认「界面顺眼」是否成立')

  assert.equal(detail.decision.kind, 'approve-plan')
  assert.deepEqual(
    detail.decision.criteria.map((item) => [item.id, item.claims.map((claim) => claim.text)]),
    [
      ['AC-1', ['命令 check 的退出码是 0（本次假执行器固定通过）', '没有覆盖命令 check 之外的其它行为']],
      ['AC-2', ['请用户亲眼确认「界面顺眼」是否成立']],
    ],
  )
})

test('旧检查缺声明：面板标「旧检查」，不冒充已有声明', () => {
  const store = memoryStore()
  store.write('demo', {
    project:
      '# demo\n\n阶段：executing\n\n格式：2\n\n## 目标\n\n做点事\n\n## 审批\n\n- 2026-11-23T05:00:00.000Z 批准\n',
    acceptance:
      '# 验收标准\n\n## [AC-1] 能看见\n\n- 检查：命令 check\n- 期望退出码：0\n- 允许空输出：是\n\n## [AC-2] 界面好看\n\n- 检查：判断型\n',
    plan: '# 计划\n\n## [P1] 甲\n\n- 依赖：无\n- 证据：test\n- 覆盖：AC-1\n- 文件：a.js\n\n## [P2] 乙\n\n- 依赖：无\n- 证据：test\n- 覆盖：AC-2\n- 文件：b.js\n',
    parts: '# 部分记录\n',
  })
  const state = createProjectState({
    store,
    runCommand: () => ({ code: 0, output: 'ok' }),
  })
  const { project } = state.status('demo')
  const detail = projectDetail(project)

  assert.deepEqual(detail.project.missingClaims, ['AC-1', 'AC-2'])
  assert.deepEqual(
    detail.criteria.map((item) => item.claims.map((claim) => [claim.text, claim.missing])),
    [
      [
        ['未声明证明范围（旧检查）', true],
        ['未声明证明范围（旧检查）', true],
      ],
      [['未写明请你看什么（旧检查）', true]],
    ],
  )
})

// ── 整体核对：面板标准区、计划批准卡、旧检查与重批 ────────────

test('面板标准区与计划批准卡带整体核对命令与两项声明', () => {
  const store = memoryStore()
  const state = createProjectState({ store, runCommand: () => ({ code: 0, output: 'ok' }) })
  state.startProject({
    name: 'demo',
    goal: '把登录流程做出来',
    acceptance: checked(['能登录']),
    verify: overallCheck('node test/run.js'),
  })
  state.submitPlan({
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
  })

  const detail = projectDetail(state.status('demo').project)

  assert.equal(detail.project.verifyPending, false)
  assert.equal(detail.project.verifyMissingClaims, false)
  assert.equal(detail.overallCheck.command, 'node test/run.js')
  assert.equal(detail.overallCheck.check, '命令 node test/run.js')
  assert.equal(detail.overallCheck.missing, false)
  assert.deepEqual(
    detail.overallCheck.claims.map((claim) => [claim.label, claim.text]),
    [
      ['证明了什么', '命令 node test/run.js 跑过且退出码为 0'],
      ['没证明什么', '没有覆盖这条整体核对之外的其它行为'],
    ],
  )

  assert.equal(detail.decision.kind, 'approve-plan')
  assert.equal(detail.decision.verifyPending, false)
  assert.deepEqual(detail.decision.overallCheck, detail.overallCheck)
})

test('整体核对改过：面板回到待批准计划并摊开新声明（AC 标准仍原样）', () => {
  const store = memoryStore()
  const state = createProjectState({
    store,
    runCommand: () => ({ code: 0, output: 'ok' }),
    runVerify: () => ({ ok: true, code: 0, output: 'ok' }),
  })
  state.startProject({
    name: 'demo',
    goal: '把登录流程做出来',
    acceptance: checked(['能登录']),
    verify: overallCheck('node test/run.js'),
  })
  state.submitPlan({
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)
  const before = state.status('demo').project
  const beforeDetail = projectDetail(before)

  store.write('demo', {
    project: store
      .read('demo')
      .project.replace(
        '证明了什么：命令 node test/run.js 跑过且退出码为 0',
        '证明了什么：命令 node test/run.js 跑过，退出码 0 且输出里有 pass',
      ),
  })

  const detail = projectDetail(state.status('demo').project)

  assert.equal(detail.project.phase, 'awaiting-approval')
  assert.equal(detail.project.phaseLabel, '待批准')
  assert.equal(detail.project.approved, false)
  assert.equal(detail.project.verifyPending, true)
  assert.equal(detail.decision.kind, 'approve-plan')
  assert.equal(detail.decision.verifyPending, true)
  assert.equal(detail.decision.overallCheck.claims[0].text, '命令 node test/run.js 跑过，退出码 0 且输出里有 pass')
  assert.equal(detail.overallCheck.claims[0].text, '命令 node test/run.js 跑过，退出码 0 且输出里有 pass')
  assert.deepEqual(detail.criteria, beforeDetail.criteria, 'AC 标准与声明原样，不受整体核对变化影响')
  assert.deepEqual(detail.decision.criteria.map((item) => item.id), ['AC-1'])
})

test('旧整体核对只有命令：面板标「旧检查」并提示先补声明、再重新批准计划', () => {
  const store = memoryStore()
  store.write('demo', {
    project:
      '# demo\n\n阶段：executing\n\n格式：2\n\n## 目标\n\n做点事\n\n## 核对\n\n命令：node test/run.js\n\n## 审批\n\n- 2026-11-23T05:00:00.000Z 批准\n',
    acceptance:
      '# 验收标准\n\n## [AC-1] 能看见\n\n- 检查：命令 check\n- 期望退出码：0\n- 允许空输出：是\n- 证明了什么：命令 check 退出码为 0\n- 没证明什么：没有覆盖别的行为\n',
    plan: '# 计划\n\n## [P1] 甲\n\n- 依赖：无\n- 证据：test\n- 覆盖：AC-1\n- 文件：a.js\n',
    parts: '# 部分记录\n',
  })
  const state = createProjectState({ store, runCommand: () => ({ code: 0, output: 'ok' }) })

  const detail = projectDetail(state.status('demo').project)

  assert.equal(detail.project.verifyMissingClaims, true)
  assert.equal(detail.project.verifyPending, false)
  assert.equal(detail.overallCheck.missing, true)
  assert.equal(detail.overallCheck.command, 'node test/run.js')
  assert.deepEqual(
    detail.overallCheck.claims.map((claim) => [claim.label, claim.text, claim.missing]),
    [
      ['证明了什么', '未声明证明范围（旧检查）', true],
      ['没证明什么', '未声明证明范围（旧检查）', true],
    ],
  )
  // 旧项目还在已批准状态：没有新的待批准计划卡，只在标准区与状态里点名缺声明。
  assert.equal(detail.decision.kind, null)
})

// ── 最近检查与确认卡：结果 + 当时声明快照 ────────────────────

test('部分详情带最近一次检查的结果与声明快照，和确认卡是同一份材料', async () => {
  const store = memoryStore()
  const state = createProjectState({
    store,
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => ({
      ok: true,
      report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
    }),
  })
  state.startProject({ name: 'demo', goal: '把界面做出来', acceptance: judged(['界面好看']) })
  state.submitPlan({
    parts: [{ title: '做界面', files: ['src/ui.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  state.approvePlan({ by: 'user' })
  await state.dispatchNext({})
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')

  const detail = projectDetail(state.status().project)
  const latestCheck = detail.parts[0].latestCheck

  assert.equal(latestCheck.attempt, 1)
  assert.equal(latestCheck.status, 'needs-user-verification')
  assert.equal(latestCheck.statusLabel, '待确认')
  assert.equal(latestCheck.checks.length, 1)
  const check = latestCheck.checks[0]
  assert.equal(check.stateLabel, '待你确认')
  assert.equal(check.oldSnapshot, false)
  assert.match(check.note, /不算机械通过/)
  assert.deepEqual(
    check.claims.map((claim) => [claim.label, claim.text]),
    [['请你看什么', '请用户亲眼确认「界面好看」是否成立']],
  )
  assert.match(check.detail, /判断型：留给你亲眼判断/)
  // 裁决卡（待确认候选）与部分详情的最近检查是同一份材料。
  assert.deepEqual(detail.decision.checks[0], check)
})

test('旧记录的检查没有声明快照：详情标「旧记录未保存检查声明」，不回填当前声明', () => {
  const store = memoryStore()
  const state = createProjectState({
    store,
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => null,
  })
  state.startProject({ name: 'demo', goal: '把登录做出来', acceptance: checked(['能登录']) })
  state.submitPlan({
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  state.approvePlan({ by: 'user' })
  store.write('demo', {
    parts: [
      '# 部分记录',
      '',
      '## [P1] 第 1 次 · 2026-11-23T06:00:00.000Z',
      '',
      '- 状态：done',
      '',
      '### 摘要',
      '',
      '  做完了',
      '',
      '### 证据',
      '',
      '  - test：全绿',
      '',
      '## [P1] 第 1 次 · 2026-11-23T06:00:00.000Z',
      '',
      '- 状态：accepted',
      '',
      '### 理由',
      '',
      '  检查全过：AC-1',
      '',
      '### 检查',
      '',
      '  - AC-1 通过：命令 check → 退出码 0（期望 0）',
      '    输出：ok',
      '',
    ].join('\n'),
  })

  const detail = projectDetail(state.status().project)
  assert.equal(detail.parts[0].statusLabel, '验收通过')
  const check = detail.parts[0].latestCheck.checks[0]
  assert.equal(check.oldSnapshot, true)
  assert.equal(check.stateLabel, '通过')
  assert.equal(check.claims[0].label, '检查声明')
  assert.equal(check.claims[0].text, '旧记录未保存检查声明')
  assert.match(check.note, /旧记录没有保存当时的检查声明/)
  assert.doesNotMatch(
    JSON.stringify(detail.parts[0].latestCheck),
    /本次假执行器固定通过/,
    '不回填当前验收标准里的声明',
  )
})

test('收尾验收的 AC 检查与整体核对快照进详情，确认卡与进度带同一份材料', async () => {
  const store = memoryStore()
  const state = createProjectState({
    store,
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => ({
      ok: true,
      report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
    }),
    runVerify: () => ({ ok: true, code: 0, output: 'ok' }),
  })
  state.startProject({
    name: 'demo',
    goal: '把登录做出来',
    acceptance: checked(['能登录']),
    verify: overallCheck('check'),
  })
  state.submitPlan({
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  state.approvePlan({ by: 'user' })
  await state.dispatchNext()
  state.verifyPart({ part: 'P1' })
  assert.equal(state.acceptRun({ summary: '逐条跑过', evidence: ['test：全绿'] }).ok, true)

  const detail = projectDetail(state.status().project)
  assert.equal(detail.decision.kind, 'confirm-acceptance')
  assert.deepEqual(detail.decision.checks, detail.acceptanceStage.checks)
  assert.deepEqual(detail.decision.overall, detail.acceptanceStage.overall)
  assert.equal(
    detail.decision.checks[0].claims[0].text,
    '命令 check 的退出码是 0（本次假执行器固定通过）',
  )
  assert.equal(detail.decision.overall.id, '整体核对')
  assert.equal(detail.decision.overall.command, 'check')
  assert.deepEqual(
    detail.decision.overall.claims.map((claim) => claim.label),
    ['证明了什么', '没证明什么'],
  )
})

test('待确认部分作废后：详情不再给确认卡，部分标需重验并带 stale 说明', async () => {
  const clock = manualClock()
  const store = memoryStore()
  const state = createProjectState({
    store,
    now: clock.now,
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => ({
      ok: true,
      report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
    }),
  })
  state.startProject({ name: 'demo', goal: '把界面做出来', acceptance: judged(['界面好看']) })
  state.submitPlan({
    parts: [{ title: '做界面', files: ['src/ui.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  state.approvePlan({ by: 'user' })
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  let detail = projectDetail(state.status().project)
  assert.equal(detail.decision.kind, 'confirm-part')
  assert.equal(detail.parts[0].stale, false)
  assert.deepEqual(detail.project.stalePending, [])

  clock.tick()
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '请用户亲眼确认「界面好看」是否成立',
        '请用户亲眼确认「界面好看」且重点突出',
      ),
  })
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)

  detail = projectDetail(state.status().project)
  assert.equal(detail.decision.kind, null)
  assert.equal(detail.project.acceptanceStale, false)
  assert.deepEqual(detail.project.stalePending, ['P1'])
  assert.equal(detail.parts[0].status, 'needs-reverify')
  assert.equal(detail.parts[0].statusLabel, '按旧检查验过，需重验')
  assert.equal(detail.parts[0].stale, true)
  assert.equal(detail.acceptanceStage.state, 'none')
})

test('收尾旧结果作废后：详情不带确认卡，收尾进度带 stale 与旧快照；重跑后恢复确认卡', async () => {
  const clock = manualClock()
  const store = memoryStore()
  const state = createProjectState({
    store,
    now: clock.now,
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => ({
      ok: true,
      report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
    }),
    runVerify: () => ({ ok: true, code: 0, output: 'ok' }),
  })
  state.startProject({
    name: 'demo',
    goal: '把登录做出来',
    acceptance: checked(['能登录']),
    verify: overallCheck('check'),
  })
  state.submitPlan({
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  state.approvePlan({ by: 'user' })
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  assert.equal(state.acceptRun({ summary: '逐条跑过', evidence: ['test：全绿'] }).ok, true)
  let detail = projectDetail(state.status().project)
  assert.equal(detail.decision.kind, 'confirm-acceptance')
  assert.equal(detail.project.acceptanceStale, false)
  assert.equal(detail.acceptanceStage.state, 'pending-confirmation')

  clock.tick()
  store.write('demo', {
    project: store
      .read('demo')
      .project.replace(
        '没证明什么：没有覆盖这条整体核对之外的其它行为',
        '没证明什么：没验证真实浏览器里的点击',
      ),
  })
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)

  detail = projectDetail(state.status().project)
  assert.equal(detail.decision.kind, null)
  assert.equal(detail.project.acceptanceStale, true)
  assert.equal(detail.acceptanceStage.state, 'needs-run')
  assert.equal(detail.acceptanceStage.stale, true)
  assert.equal(detail.parts[0].status, 'accepted', '整体核对改动不自动作废已通过的部分')
  assert.equal(
    detail.acceptanceStage.checks[0].claims[0].text,
    '命令 check 的退出码是 0（本次假执行器固定通过）',
  )
  assert.equal(
    detail.acceptanceStage.overall.claims[1].text,
    '没有覆盖这条整体核对之外的其它行为',
    '作废的旧材料仍展示当时的旧声明快照',
  )

  clock.tick()
  assert.equal(state.acceptRun({ summary: '重跑过了', evidence: ['test：全绿'] }).ok, true)
  detail = projectDetail(state.status().project)
  assert.equal(detail.decision.kind, 'confirm-acceptance')
  assert.equal(detail.project.acceptanceStale, false)
  assert.equal(detail.acceptanceStage.state, 'pending-confirmation')
  assert.equal(detail.acceptanceStage.overall.claims[1].text, '没验证真实浏览器里的点击')
})
