import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createProjectState } from '../lib/project-state.js'
import { formatStatus } from '../lib/format.js'
import { projectDetail } from '../lib/panel-data.js'
import { memoryStore } from './memory-store.js'
import { REVIEW, approved, asLegacyProject, manualClock, stripSnapshotLines } from './world.js'

const AT = '2026-11-23T06:00:00.000Z'

const DONE = {
  ok: true,
  report: { status: 'done', summary: '做完了', evidence: ['test：ok'], review: REVIEW },
}

function criterion(text, command, extra = {}) {
  return {
    text,
    check: {
      kind: 'command',
      command,
      expectExit: 0,
      allowEmptyOutput: true,
      proves: `命令 ${command} 跑完且退出码为 0`,
      notProves: '没有覆盖这条命令之外的其它行为',
      ...extra,
    },
  }
}

function acceptanceFile(checks) {
  return [
    '# 验收标准',
    '',
    ...checks.flatMap(([id, text, command]) => [
      `## [${id}] ${text}`,
      '',
      `- 检查：命令 ${command}`,
      '- 期望退出码：0',
      '- 允许空输出：是',
      `- 证明了什么：命令 ${command} 跑完且退出码为 0`,
      '- 没证明什么：没有覆盖这条命令之外的其它行为',
      '',
    ]),
  ].join('\n')
}

function scenario() {
  // 世界由 test/world.js 搭；这两条用例要的就是「一条标准一个部分」。
  return approved({
    goal: '把两件事做出来',
    acceptance: [criterion('甲', 'check-a'), criterion('乙', 'check-b')],
    parts: [
      { title: '做甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '做乙', files: ['b.js'], evidence: 'test', covers: ['AC-2'] },
    ],
    runChild: async () => DONE,
    preRun: false,
  })
}

test('改一条检查：只有这一条待批准，另一条的标准照常能派', async () => {
  const { store, state } = scenario()

  store.write('demo', {
    acceptance: acceptanceFile([
      ['AC-1', '甲', 'check-a2'],
      ['AC-2', '乙', 'check-b'],
    ]),
  })

  const { project } = state.status('demo')
  assert.deepEqual(project.pendingCriteria, ['AC-1'])

  const result = await state.dispatchAll()
  assert.equal(result.ok, true)
  assert.deepEqual(result.parts, ['P2'], '只派不覆盖待批准标准的那个部分')
})

test('覆盖待批准标准的部分：不能验收', async () => {
  const { store, state } = scenario()
  await state.dispatchNext() // P1 先做完

  store.write('demo', {
    acceptance: acceptanceFile([
      ['AC-1', '甲', 'check-a2'],
      ['AC-2', '乙', 'check-b'],
    ]),
  })

  const verify = state.verifyPart({ part: 'P1' })

  assert.equal(verify.ok, false)
  assert.match(verify.problem, /还没批准/)
  assert.match(verify.problem, /AC-1/)
})

test('单独批准之后项目仍在执行阶段，不退回待批准', () => {
  const { store, state } = scenario()

  store.write('demo', {
    acceptance: acceptanceFile([
      ['AC-1', '甲', 'check-a2'],
      ['AC-2', '乙', 'check-b'],
    ]),
  })

  const approved = state.approveCriteria({ by: 'user', ids: ['AC-1'] })

  assert.equal(approved.ok, true)
  const { project } = state.status('demo')
  assert.equal(project.phase, 'executing', '不退回待批准')
  assert.deepEqual(project.pendingCriteria, [])
})

test('按旧检查验收过的部分会标成需重验，可以重新派分', async () => {
  const { store, state } = scenario()
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).ok, true)

  store.write('demo', {
    acceptance: acceptanceFile([
      ['AC-1', '甲', 'check-a2'],
      ['AC-2', '乙', 'check-b'],
    ]),
  })
  state.approveCriteria({ by: 'user', ids: ['AC-1'] })

  const { project } = state.status('demo')
  assert.equal(project.partStatus.P1, 'needs-reverify')
  assert.equal(project.verified.has('P1'), false)

  const next = state.nextPart()
  assert.equal(next.ok, true)
  assert.equal(next.part.id, 'P1')
})

test('还有标准待批准时不能做收尾验收', async () => {
  const store = memoryStore()
  const state = createProjectState({
    store,
    now: () => Date.parse(AT),
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => DONE,
    preRun: false,
  })
  state.startProject({ name: 'demo', goal: '做点事', acceptance: [criterion('甲', 'check-a')] })
  state.submitPlan({ parts: [{ title: '做甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })
  state.approvePlan({ by: 'user' })
  await state.dispatchNext()
  state.verifyPart({ part: 'P1' })

  store.write('demo', { acceptance: acceptanceFile([['AC-1', '甲', 'check-a2']]) })

  const result = state.acceptRun({ summary: '跑过' })

  assert.equal(result.ok, false)
  assert.match(result.problem, /还没批准/)
})

test('单条批准只认用户', () => {
  const { store, state } = scenario()
  store.write('demo', {
    acceptance: acceptanceFile([
      ['AC-1', '甲', 'check-a2'],
      ['AC-2', '乙', 'check-b'],
    ]),
  })

  const result = state.approveCriteria({ by: 'model' })

  assert.equal(result.ok, false)
  assert.match(result.problem, /用户/)
})

test('没有待批准的检查时，单条批准会被拒', () => {
  const { state } = scenario()

  const result = state.approveCriteria({ by: 'user' })

  assert.equal(result.ok, false)
  assert.match(result.problem, /没有待批准/)
})

test('改标准的文字仍然走整份计划重批', () => {
  const { store, state } = scenario()

  store.write('demo', {
    acceptance: acceptanceFile([['AC-1', '甲改过了', 'check-a'], ['AC-2', '乙', 'check-b']]),
  })

  const next = state.nextPart()
  assert.equal(next.ok, false)
  assert.match(next.problem, /验收标准/)

  const approved = state.approveCriteria({ by: 'user' })
  assert.equal(approved.ok, false)
  assert.match(approved.problem, /验收标准/)
})

// ── 声明也是检查定义的一部分 ─────────────────────────────────

test('只改声明：该条待批准，其他检查的批准时间与状态保持；单独批准带回新声明', async () => {
  const { store, state } = scenario()
  const before = state.status().project.checkApprovals

  store.write('demo', {
    acceptance: acceptanceFile([
      ['AC-1', '甲', 'check-a2'],
      ['AC-2', '乙', 'check-b'],
    ]).replace(
      '- 证明了什么：命令 check-a2 跑完且退出码为 0',
      '- 证明了什么：命令 check-a2 跑完，退出码为 0 且输出里出现 ok',
    ),
  })

  const { project } = state.status('demo')
  assert.deepEqual(project.pendingCriteria, ['AC-1'])
  assert.deepEqual(
    project.checkApprovals.find((entry) => entry.id === 'AC-2'),
    before.find((entry) => entry.id === 'AC-2'),
    '没改的那条指纹与批准时间原样保留',
  )

  // 覆盖 AC-1 的 P1 被挡住，只覆盖 AC-2 的 P2 照常能派。
  const dispatched = await state.dispatchAll()
  assert.equal(dispatched.ok, true, dispatched.problem)
  assert.deepEqual(dispatched.parts, ['P2'])

  const approvedAgain = state.approveCriteria({ by: 'user', ids: ['AC-1'] })
  assert.equal(approvedAgain.ok, true, approvedAgain.problem)
  assert.deepEqual(approvedAgain.ids, ['AC-1'])
  assert.equal(
    approvedAgain.approved[0].check.proves,
    '命令 check-a2 跑完，退出码为 0 且输出里出现 ok',
    '批准回执要带回这次收下的新声明原文',
  )

  const after = state.status('demo').project
  assert.deepEqual(after.pendingCriteria, [])
  assert.notEqual(
    after.checkApprovals.find((entry) => entry.id === 'AC-1').hash,
    before.find((entry) => entry.id === 'AC-1').hash,
    '重新批准后钉下含新声明的检查指纹',
  )
  assert.deepEqual(
    after.checkApprovals.find((entry) => entry.id === 'AC-2'),
    before.find((entry) => entry.id === 'AC-2'),
  )
})

test('只改声明也挡住验收：没重新批准的检查不能参与判定', async () => {
  const { store, state } = scenario()
  await state.dispatchNext() // P1 做完了，覆盖 AC-1

  store.write('demo', {
    acceptance: acceptanceFile([
      ['AC-1', '甲', 'check-a2'],
      ['AC-2', '乙', 'check-b'],
    ]).replace(
      '- 没证明什么：没有覆盖这条命令之外的其它行为',
      '- 没证明什么：没有覆盖这条命令之外的其它行为，也没验证界面',
    ),
  })

  const verify = state.verifyPart({ part: 'P1' })
  assert.equal(verify.ok, false)
  assert.match(verify.problem, /还没批准/)
  assert.match(verify.problem, /AC-1/)
})

test('只改声明并重批后：按旧声明验收通过的部分变成需重验，可以重新派分', async () => {
  const { store, state } = scenario()
  await state.dispatchNext() // P1 做完，覆盖 AC-1
  assert.equal(state.verifyPart({ part: 'P1' }).ok, true)
  assert.equal(state.status('demo').project.verified.has('P1'), true)

  store.write('demo', {
    acceptance: acceptanceFile([
      ['AC-1', '甲', 'check-a2'],
      ['AC-2', '乙', 'check-b'],
    ]).replace(
      '- 证明了什么：命令 check-a2 跑完且退出码为 0',
      '- 证明了什么：命令 check-a2 跑完，退出码为 0 且输出里出现 ok',
    ),
  })
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)

  const { project } = state.status('demo')
  assert.equal(project.partStatus.P1, 'needs-reverify')
  assert.equal(project.verified.has('P1'), false)

  const next = state.nextPart()
  assert.equal(next.ok, true)
  assert.equal(next.part.id, 'P1')
})

test('只改判断型的「请你看什么」同样使该条待批准，单独批准带回新声明', () => {
  const { store, state } = approved({
    acceptance: [
      criterion('甲', 'check-a'),
      { text: '界面顺眼', check: { kind: 'judgement', lookFor: '看排版是否清楚' } },
    ],
    parts: [{ title: '做', files: ['a.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] }],
  })

  const markdown = `${acceptanceFile([['AC-1', '甲', 'check-a']])}\n## [AC-2] 界面顺眼\n\n- 检查：判断型\n- 请你看什么：看排版是否清楚、重点是否突出\n`
  store.write('demo', { acceptance: markdown })

  assert.deepEqual(state.status('demo').project.pendingCriteria, ['AC-2'])
  const approvedAgain = state.approveCriteria({ by: 'user', ids: ['AC-2'] })
  assert.equal(approvedAgain.ok, true, approvedAgain.problem)
  assert.equal(approvedAgain.approved[0].check.lookFor, '看排版是否清楚、重点是否突出')
  assert.deepEqual(state.status('demo').project.pendingCriteria, [])
})

test('单独批准拒绝为缺声明的检查写入批准，并点名要补哪一项', () => {
  const { store, state } = scenario()

  store.write('demo', {
    acceptance:
      '# 验收标准\n\n## [AC-1] 甲\n\n- 检查：命令 check-a2\n- 期望退出码：0\n- 允许空输出：是\n\n## [AC-2] 乙\n\n- 检查：命令 check-b\n- 期望退出码：0\n- 允许空输出：是\n',
  })
  assert.equal(state.reopenCriteria({ by: 'user' }).ok, true)
  const before = store.read('demo').project

  const refused = state.approveCriteria({ by: 'user' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /AC-1/)
  assert.match(refused.problem, /证明了什么/)
  assert.match(refused.problem, /没证明什么/)
  assert.equal(store.read('demo').project, before, '拒绝时一个字都不改')
})

// ── 改声明并重批之后：旧结果不能再确认 ─────────────────────────

const JUDGED_LAYOUT = {
  text: '界面顺眼',
  check: { kind: 'judgement', lookFor: '看排版是否清楚' },
}

test('改声明并重批后：已由用户确认的部分也变成需重验，未改动的部分保持通过', async () => {
  const clock = manualClock()
  const { store, state } = approved({
    now: clock.now,
    acceptance: [criterion('甲', 'check-a'), JUDGED_LAYOUT],
    parts: [
      { title: '做甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '做界面', files: ['b.js'], evidence: 'test', covers: ['AC-2'] },
    ],
    runChild: async () => DONE,
    preRun: false,
  })
  await state.dispatchAll()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  assert.equal(state.verifyPart({ part: 'P2' }).verdict, 'needs-user-verification')
  assert.equal(state.confirmPart({ by: 'user', part: 'P2' }).ok, true)
  let project = state.status('demo').project
  assert.equal(project.verified.has('P1'), true)
  assert.equal(project.verified.has('P2'), true)

  clock.tick()
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '- 请你看什么：看排版是否清楚',
        '- 请你看什么：看排版是否清楚、重点是否突出',
      ),
  })
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-2'] }).ok, true)

  project = state.status('demo').project
  assert.equal(project.partStatus.P2, 'needs-reverify', '用户确认过的旧结果同样要重验')
  assert.equal(project.verified.has('P2'), false)
  assert.equal(project.partStatus.P1, 'accepted', '没改的标准所覆盖的部分保持原状')
  assert.equal(project.verified.has('P1'), true)
  assert.equal(project.decision.kind, null, '旧确认不能再占「等你确认」的位置')
  const refused = state.confirmPart({ by: 'user', part: 'P2' })
  assert.equal(refused.ok, false, '已经确认过的旧结果也不能再点头')
  assert.match(refused.problem, /待确认|没有待确认/)
})

test('改声明并重批后：待确认的部分不再等你确认，重新派分验收后新结果带新快照', async () => {
  const clock = manualClock()
  const { store, state } = approved({
    now: clock.now,
    acceptance: [JUDGED_LAYOUT],
    parts: [{ title: '做界面', files: ['ui.js'], evidence: 'test', covers: ['AC-1'] }],
    runChild: async () => DONE,
    preRun: false,
  })
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  const before = state.status('demo').project
  assert.equal(before.records.at(-1).checks[0].snapshot.lookFor, '看排版是否清楚')

  clock.tick()
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace('- 请你看什么：看排版是否清楚', '- 请你看什么：看排版是否清楚、重点是否突出'),
  })
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)

  let project = state.status('demo').project
  assert.deepEqual(project.stalePending, ['P1'])
  assert.equal(project.partStatus.P1, 'needs-reverify')
  assert.equal(project.decision.kind, null)
  const refused = state.confirmPart({ by: 'user', part: 'P1' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /旧待确认结果已作废/)
  assert.match(refused.problem, /重新派分并验收/)

  const text = formatStatus(project)
  assert.match(text, /旧待确认结果已作废/)
  assert.match(text, /旧的待确认材料不能再点头/)
  const detail = projectDetail(project)
  assert.equal(detail.decision.kind, null)
  assert.equal(detail.parts[0].status, 'needs-reverify')
  assert.equal(detail.parts[0].statusLabel, '按旧检查验过，需重验')
  assert.equal(detail.parts[0].stale, true)
  assert.deepEqual(detail.project.stalePending, ['P1'])

  clock.tick()
  const next = state.nextPart()
  assert.equal(next.ok, true, next.problem)
  assert.equal(next.part.id, 'P1')
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  project = state.status('demo').project
  assert.deepEqual(project.stalePending, [])
  assert.equal(project.decision.kind, 'confirm-part')
  assert.equal(project.decision.checks[0].claims[0].text, '看排版是否清楚、重点是否突出')

  const pending = project.records.filter(
    (record) => record.partId === 'P1' && record.status === 'needs-user-verification',
  )
  assert.equal(pending.length, 2)
  assert.equal(pending[0].checks[0].snapshot.lookFor, '看排版是否清楚', '旧记录保留旧快照')
  assert.equal(pending[1].checks[0].snapshot.lookFor, '看排版是否清楚、重点是否突出', '新结果带新快照')
  assert.equal(state.confirmPart({ by: 'user', part: 'P1' }).ok, true)
  assert.equal(state.status('demo').project.verified.has('P1'), true)
})

test('改声明并重批后：待确认的收尾验收作废，重验部分并重跑收尾后才能完成', async () => {
  const clock = manualClock()
  const { store, state } = approved({
    now: clock.now,
    acceptance: [criterion('甲', 'check-a'), JUDGED_LAYOUT],
    parts: [{ title: '做全套', files: ['a.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] }],
    runChild: async () => DONE,
    preRun: false,
  })
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  assert.equal(state.confirmPart({ by: 'user', part: 'P1' }).ok, true)
  assert.equal(state.acceptRun({ summary: '逐条跑过', evidence: ['test：全绿'] }).ok, true)
  let project = state.status('demo').project
  assert.equal(project.acceptancePending, true)
  assert.equal(project.decision.kind, 'confirm-acceptance')

  clock.tick()
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '- 证明了什么：命令 check-a 跑完且退出码为 0',
        '- 证明了什么：命令 check-a 重新跑过且退出码为 0',
      ),
  })
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)

  project = state.status('demo').project
  assert.equal(project.acceptancePending, false)
  assert.equal(project.acceptanceStale, true)
  assert.equal(project.allDone, false)
  assert.equal(project.decision.kind, null)
  assert.equal(project.partStatus.P1, 'needs-reverify')
  const refused = state.acceptProject({ by: 'user' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /旧结果已作废/)
  assert.match(refused.problem, /重新跑一遍收尾验收/)
  const skipped = state.acceptRun({ summary: '再跑', evidence: ['test：全绿'] })
  assert.equal(skipped.ok, false, '部分还没重验，收尾不能跳过')
  assert.match(skipped.problem, /没验收通过/)

  clock.tick()
  assert.equal(state.nextPart().part.id, 'P1')
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  assert.equal(state.confirmPart({ by: 'user', part: 'P1' }).ok, true)
  project = state.status('demo').project
  assert.equal(project.allPartsVerified, true)
  assert.equal(project.acceptanceStale, true)
  assert.equal(project.acceptancePending, false)
  assert.equal(project.acceptanceStage.state, 'needs-run')
  assert.equal(project.acceptanceStage.stale, true)
  assert.equal(project.decision.kind, null)
  const text = formatStatus(project)
  assert.match(text, /上一轮收尾验收的旧结果已作废/)
  assert.match(text, /最近一次收尾验收重跑的检查与当时声明（旧结果，已作废，仅作历史）/)
  assert.equal(state.acceptProject({ by: 'user' }).ok, false, '旧收尾结果仍不能再确认')

  clock.tick()
  assert.equal(state.acceptRun({ summary: '重新跑过', evidence: ['test：全绿'] }).ok, true)
  project = state.status('demo').project
  assert.equal(project.acceptancePending, true)
  assert.equal(project.acceptanceStale, false)
  assert.equal(project.decision.kind, 'confirm-acceptance')
  const runs = project.acceptanceRun.filter(
    (record) => record.status === 'needs-user-verification' && record.checks?.length > 0,
  )
  assert.equal(runs.length, 2, '旧收尾记录仍在，新收尾另记一条')
  assert.equal(runs[0].checks[0].snapshot.proves, '命令 check-a 跑完且退出码为 0')
  assert.equal(runs[1].checks[0].snapshot.proves, '命令 check-a 重新跑过且退出码为 0')
  assert.equal(state.acceptProject({ by: 'user' }).ok, true)
  assert.equal(state.status('demo').project.allDone, true)
})

test('走整份计划重批也一样：变过的检查让旧结果作废，没变的检查批准原样保留', async () => {
  const clock = manualClock()
  const { store, state } = approved({
    now: clock.now,
    acceptance: [criterion('甲', 'check-a'), criterion('乙', 'check-b')],
    parts: [
      { title: '做甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '做乙', files: ['b.js'], evidence: 'test', covers: ['AC-2'] },
    ],
    runChild: async () => DONE,
    preRun: false,
  })
  await state.dispatchAll()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  assert.equal(state.verifyPart({ part: 'P2' }).verdict, 'accepted')
  assert.equal(state.acceptRun({ summary: '逐条跑过', evidence: ['test：全绿'] }).ok, true)
  const before = state.status('demo').project.checkApprovals

  clock.tick()
  // 用户直接改了 AC-1 的检查命令，再走「重开标准 + 重新批准计划」这整份重批路径。
  store.write('demo', {
    acceptance: store.read('demo').acceptance.replace('- 检查：命令 check-a', '- 检查：命令 check-a2'),
  })
  assert.equal(state.reopenCriteria({ by: 'user' }).ok, true)
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)

  const project = state.status('demo').project
  assert.equal(project.pendingCriteria.length, 0)
  const one = project.checkApprovals.find((entry) => entry.id === 'AC-1')
  const two = project.checkApprovals.find((entry) => entry.id === 'AC-2')
  assert.notEqual(one.hash, before[0].hash)
  assert.equal(one.chg, clock.at, '整份重批也要把变过的检查记成变过')
  assert.deepEqual(two, before[1], '没变的检查批准时间与状态原样保留')
  assert.equal(project.partStatus.P1, 'needs-reverify')
  assert.equal(project.partStatus.P2, 'accepted')
  assert.equal(project.verified.has('P1'), false)
  assert.equal(project.verified.has('P2'), true)
  assert.equal(project.acceptanceStale, true)
  assert.equal(project.acceptancePending, false)
  assert.equal(project.decision.kind, null)
  const refused = state.acceptProject({ by: 'user' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /旧结果已作废/)
  const next = state.nextPart()
  assert.equal(next.ok, true, next.problem)
  assert.equal(next.part.id, 'P1')
})

test('旧项目只补了一部分声明：带编号只批准写全的那条，缺声明的仍被点名挡住', async () => {
  const clock = manualClock()
  const { store, state } = approved({
    now: clock.now,
    acceptance: [criterion('甲', 'check-a'), criterion('乙', 'check-b')],
    parts: [
      { title: '做甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '做乙', files: ['b.js'], evidence: 'test', covers: ['AC-2'] },
    ],
    runChild: async () => DONE,
    preRun: false,
  })
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P2' }).verdict, 'accepted')

  // 回到没有声明、没有 `## 标准`、旧记录没有快照的 0.8.1 旧项目。
  asLegacyProject(store, 'demo', { standard: false, overall: false })
  store.write('demo', { parts: stripSnapshotLines(store.read('demo').parts) })

  // 主对话只给 AC-2 补了声明：AC-1 还是没声明的旧检查。
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '- 检查：命令 check-b\n- 期望退出码：0\n- 允许空输出：是\n',
        '- 检查：命令 check-b\n- 期望退出码：0\n- 允许空输出：是\n- 证明了什么：命令 check-b 跑完且退出码为 0\n- 没证明什么：没有覆盖这条命令之外的其它行为\n',
      ),
  })

  let project = state.status('demo').project
  assert.deepEqual(project.missingClaims, ['AC-1'])
  assert.deepEqual(project.pendingCriteria, ['AC-2'], '写了声明的旧检查必须有批准记录')
  assert.equal(project.partStatus.P1, 'accepted', '还没批准任何一条，旧结果先不动')
  let text = formatStatus(project)
  assert.match(text, /缺检查声明：AC-1/)
  assert.match(text, /待批准的检查：AC-2/)

  // 不带编号（含缺声明的 AC-1）与点名 AC-1：都被拒，且一字不写。
  const before = JSON.stringify(store.read('demo'))
  for (const result of [
    state.approveCriteria({ by: 'user' }),
    state.approveCriteria({ by: 'user', ids: ['AC-1'] }),
  ]) {
    assert.equal(result.ok, false)
    assert.match(result.problem, /AC-1/)
    assert.match(result.problem, /证明了什么/)
    assert.match(result.problem, /没证明什么/)
  }
  assert.equal(JSON.stringify(store.read('demo')), before, '被拒时一字不写')

  // 带编号只批准写全声明的 AC-2：它覆盖的旧通过部分变成「需重验」，AC-1 原样。
  clock.tick()
  const one = state.approveCriteria({ by: 'user', ids: ['AC-2'] })
  assert.equal(one.ok, true, one.problem)
  assert.deepEqual(one.ids, ['AC-2'])
  project = state.status('demo').project
  assert.deepEqual(project.missingClaims, ['AC-1'])
  assert.equal(project.partStatus.P1, 'accepted')
  assert.equal(project.partStatus.P2, 'needs-reverify')
  assert.equal(project.verified.has('P2'), false)
  text = formatStatus(project)
  assert.match(text, /缺检查声明：AC-1/)
  assert.match(text, /按旧检查验过，需重验/)
  assert.match(projectDetail(project).criteria[0].claims[0].text, /未声明证明范围（旧检查）/)
  assert.equal(projectDetail(project).criteria[1].pendingApproval, false)

  // AC-1 没补齐前，验收仍被挡住 —— 哪怕 P2 已经重新派分、拿到候选完成回报。
  clock.tick()
  assert.equal(state.nextPart().part.id, 'P2', '没被缺声明挡住的是待重验的 P2')
  assert.equal((await state.dispatchNext()).ok, true)
  const verified = state.verifyPart({ part: 'P2' })
  assert.equal(verified.ok, false)
  assert.match(verified.problem, /AC-1/)
  assert.match(verified.problem, /缺声明/)
})
