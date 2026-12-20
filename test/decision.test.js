import { test } from 'node:test'
import assert from 'node:assert/strict'

import { acceptanceStage, openDecision } from '../lib/decision.js'
import { formatStatus } from '../lib/format.js'
import { projectDetail } from '../lib/panel-data.js'
import { createProjectState } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'
// 台账用共享的 writeRecords：手写 parts.md 的格式只有 test/world.js:134 一份。
import { REVIEW, manualClock, started as worldStarted, world, writeRecords } from './world.js'
import { checked, judged, overallCheck } from './fixtures.js'

function machine({ report = null, failing = [], processId = undefined, ...rest } = {}) {
  // 其余注入原样转发（commandName 这类配置别在测试辅助里悄悄丢掉）。
  return worldStarted({ report, failing, processId, ...rest, acceptance: checked(['能登录']) })
}

function started(options) {
  const built = machine(options)
  built.state.submitPlan({
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  return built
}

function approved(options) {
  const built = started(options)
  built.state.approvePlan({ by: 'user' })
  return built
}

function twoParts(options) {
  const built = machine(options)
  built.state.submitPlan({
    parts: [
      { title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '写文档', files: ['docs/a.md'], evidence: 'artifact', covers: ['AC-1'] },
    ],
  })
  built.state.approvePlan({ by: 'user' })
  return built
}

// ── 四种裁决 ──────────────────────────────────────────────

test('没有东西在等用户时，裁决是空的', () => {
  const { state } = approved()

  const { project } = state.status()

  assert.deepEqual(project.decision, { kind: null, alsoWaiting: 0 })
})

test('计划待批准时，裁决是批准计划，打回落到驳回计划', () => {
  const { state } = started()

  const { project } = state.status()

  assert.equal(project.decision.kind, 'approve-plan')
  assert.deepEqual(project.decision.actions.yes, { action: 'approvePlan' })
  assert.deepEqual(project.decision.actions.no, { action: 'rejectPlan', requiresReason: true })
})

test('判断型部分等确认时，裁决是确认那一个部分，材料一起带上', async () => {
  const { state } = approved({
    report: { status: 'needs-user-verification', summary: '看眼界面', evidence: ['docs/a.png'] },
  })

  await state.dispatchNext({})
  const { project } = state.status()

  assert.deepEqual(
    [project.decision.kind, project.decision.partId, project.decision.title, project.decision.summary],
    ['confirm-part', 'P1', '做登录页', '看眼界面'],
  )
  assert.deepEqual(project.decision.evidence, ['docs/a.png'])
  assert.deepEqual(project.decision.actions.yes, { action: 'confirmPart', partId: 'P1' })
  assert.deepEqual(project.decision.actions.no, {
    action: 'declinePart',
    partId: 'P1',
    requiresReason: true,
  })
})

test('收尾验收跑完等点头时，裁决是确认收尾验收，打回落到收尾', async () => {
  const { state } = approved({
    report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
  })

  await state.dispatchNext({})
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  assert.equal(state.acceptRun({ summary: '整体跑过了', evidence: ['node test/run.js 通过'] }).ok, true)

  const { project } = state.status()

  assert.equal(project.decision.kind, 'confirm-acceptance')
  assert.equal(project.decision.summary, '整体跑过了')
  assert.deepEqual(project.decision.actions.no, { action: 'declineAcceptance', requiresReason: true })
})

// ── 卡住的部分 ────────────────────────────────────────────

test('单个部分被阻塞时，裁决是解除它，并说清需要用户给什么', () => {
  const { state } = twoParts()

  state.requestBlock({ part: 'P1', condition: 'missing-user-input', detail: '缺一个 API key' })
  const { project } = state.status()

  assert.equal(project.decision.kind, 'unblock')
  assert.equal(project.decision.partId, 'P1')
  assert.equal(project.decision.candidates.length, 1)
  assert.equal(project.decision.candidates[0].need, '缺一个 API key')
  assert.deepEqual(project.decision.actions.yes, {
    action: 'resolvePart',
    partId: 'P1',
    requiresReason: true,
  })
  // 解除没有「打回」这个动作。
  assert.equal(project.decision.actions.no, null)
})

test('多个部分同时卡住时，裁决列出候选，但不替用户挑一个', () => {
  const { state } = twoParts()

  state.requestBlock({ part: 'P1', condition: 'missing-user-input', detail: '缺 API key' })
  state.requestBlock({ part: 'P2', condition: 'criteria-change', detail: '标准要改' })
  const { project } = state.status()

  assert.equal(project.decision.kind, 'unblock')
  assert.deepEqual(
    project.decision.candidates.map((item) => [item.partId, item.status]),
    [
      ['P1', 'blocked'],
      ['P2', 'blocked'],
    ],
  )
  assert.equal(project.decision.partId, undefined)
  assert.deepEqual(project.decision.actions.yes, { action: 'resolvePart', requiresReason: true })
})

test('别的进程断在半路的在飞，也算等用户处理', () => {
  const { store, state } = twoParts({ processId: 'pid-2' })

  writeRecords(store, [{ partId: 'P1', status: 'running', instance: 'pid-1' }])
  const { project } = state.status()

  assert.equal(project.decision.kind, 'unblock')
  assert.equal(project.decision.candidates[0].status, 'interrupted')
})

// ── 多个部分同时待确认：逐条列出，不挑一个 ────────────────

/** 两个部分都停在「待确认」：逐部分确认的起点。 */
function twoPending(options = {}) {
  const { store, state } = twoParts(options)
  writeRecords(store, [
    { partId: 'P1', status: 'needs-user-verification', summary: '看眼 P1', evidence: ['docs/1.png'] },
    { partId: 'P2', status: 'needs-user-verification', summary: '看眼 P2', evidence: ['docs/2.png'] },
  ])
  return state
}

test('多个部分同时待确认时，裁决逐条列出候选，材料各带各的', () => {
  const state = twoPending()
  const { project } = state.status()

  assert.equal(project.decision.kind, 'confirm-part')
  assert.deepEqual(
    project.decision.candidates.map((item) => [item.partId, item.title, item.summary, item.evidence]),
    [
      ['P1', '做登录页', '看眼 P1', ['docs/1.png']],
      ['P2', '写文档', '看眼 P2', ['docs/2.png']],
    ],
  )
  // 不再是「记录坏了」：没有 problem，也没替用户挑一个。
  assert.equal(project.decision.problem, undefined)
  assert.equal(project.decision.partId, undefined)
  assert.deepEqual(project.decision.actions.yes, { action: 'confirmPart' })
  assert.deepEqual(project.decision.actions.no, { action: 'declinePart', requiresReason: true })
})

test('逐部分确认：不带编号时要求指名，带编号只动那一个', () => {
  const state = twoPending()

  const unnamed = state.confirmPart({ by: 'user' })
  assert.equal(unnamed.ok, false)
  assert.match(unnamed.problem, /多个部分同时等你确认/)
  assert.match(unnamed.problem, /P1、P2/)
  assert.match(unnamed.problem, /编号/)

  assert.equal(state.confirmPart({ by: 'user', part: 'P2' }).ok, true)
  const after = state.status().project
  assert.equal(after.partStatus.P2, 'confirmed')
  assert.equal(after.partStatus.P1, 'needs-user-verification')
  // 只剩一个在等时，裁决回到旧的扁平形状。
  assert.equal(after.decision.kind, 'confirm-part')
  assert.equal(after.decision.partId, 'P1')

  const declined = state.declinePart({ by: 'user', part: 'P1', reason: '按钮太小' })
  assert.equal(declined.ok, true)
  assert.equal(state.status().project.partStatus.P1, 'declined')
})

test('逐部分确认：带不存在的编号时明确说计划里没有这个部分', () => {
  const state = twoPending()

  for (const result of [
    state.confirmPart({ by: 'user', part: 'P9' }),
    state.declinePart({ by: 'user', part: 'P9', reason: '不对' }),
  ]) {
    assert.equal(result.ok, false)
    assert.match(result.problem, /计划里没有部分「P9」/)
  }
  // 编号认错不会顺手确认别的部分。
  assert.equal(state.status().project.partStatus.P1, 'needs-user-verification')
  assert.equal(state.status().project.partStatus.P2, 'needs-user-verification')
})

test('多个待确认的「指名」提示跟着命令名走：状态机与状态文本都不是写死 /manager', () => {
  const state = twoPending({ commandName: 'boss' })

  // 状态机那句（无编号确认 / 打回的 problem）用项目的命令名。
  const unnamed = state.confirmPart({ by: 'user' })
  assert.equal(unnamed.ok, false)
  assert.match(unnamed.problem, /\/boss confirm P1/)
  assert.match(unnamed.problem, /\/boss decline P1/)

  // 状态文本印的是同一句，不另造一份文案。
  const text = formatStatus(state.status().project)
  assert.match(text, /\/boss confirm P1/)
  assert.doesNotMatch(text, /\/manager confirm P1/)
})

// ── 优先级 ────────────────────────────────────────────────

test('阻塞与待确认同时开着时，先给解除阻塞，并把其余数目带上', async () => {
  const { store, state } = twoParts({
    report: { status: 'needs-user-verification', summary: '看眼界面', evidence: ['docs/a.png'] },
  })

  // P1 走完一轮进入待确认；P2 没派过，直接记成阻塞。
  await state.dispatchNext({})
  writeRecords(store, [
    { partId: 'P1', status: 'needs-user-verification', summary: '看眼界面' },
    { partId: 'P2', status: 'blocked', summary: '缺 API key' },
  ])
  const { project } = state.status()

  assert.equal(project.decision.kind, 'unblock')
  assert.equal(project.decision.alsoWaiting, 1)
})

// ── 收尾验收的进度 ────────────────────────────────────────

test('收尾验收的五种进度：未到、待跑、等确认、被打回、已完成', async () => {
  const { state } = approved({
    report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
  })

  assert.deepEqual(state.status().project.acceptanceStage, { state: 'none' })

  await state.dispatchNext({})
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  assert.deepEqual(state.status().project.acceptanceStage, { state: 'needs-run' })

  state.acceptRun({ summary: '整体跑过了', evidence: ['node test/run.js 通过'] })
  assert.equal(state.status().project.acceptanceStage.state, 'pending-confirmation')

  state.declineAcceptance({ by: 'user', reason: '还差一条' })
  const returned = state.status().project.acceptanceStage
  assert.equal(returned.state, 'returned')
  assert.equal(returned.reason, '还差一条')
  // 被打回后仍带着上一轮重跑的检查与声明，方便看「当时凭的是什么」。
  assert.equal(returned.checks.length, 1)
  assert.equal(returned.checks[0].stateLabel, '通过')

  state.acceptRun({ summary: '重跑过了', evidence: ['node test/run.js 通过'] })
  state.acceptProject({ by: 'user' })
  const done = state.status().project.acceptanceStage
  assert.equal(done.state, 'done')
  // 摘要要是被确认的那次运行，不是「用户确认」这条裁决的理由。
  assert.equal(done.summary, '重跑过了')
  assert.equal(done.checks.length, 1)
})

test('放弃的项目不再给出裁决：点下去只会被拒', () => {
  const { state } = approved()

  assert.equal(state.abandonProject({ by: 'user', reason: '不做了' }).ok, true)

  const { project } = state.status()
  assert.equal(project.decision.kind, null)
  assert.equal(project.acceptanceStage.state, 'none')
})

// ── 两个展示面说的是同一件事 ──────────────────────────────

test('文本与面板 JSON 说的是同一个裁决', async () => {
  const { state } = approved({
    report: { status: 'needs-user-verification', summary: '看眼界面', evidence: ['docs/a.png'] },
  })

  await state.dispatchNext({})
  const { project } = state.status()

  const text = formatStatus(project)
  const detail = projectDetail(project)

  assert.equal(detail.decision.kind, project.decision.kind)
  assert.equal(detail.decision.partId, project.decision.partId)
  assert.match(text, /待你确认/)
  assert.match(text, /看眼界面/)
  assert.match(text, /docs\/a\.png/)
})

test('文本把多个待确认逐条摊开，并说清要带编号处理', () => {
  const state = twoPending()

  const text = formatStatus(state.status().project)

  assert.match(text, /待你确认/)
  assert.match(text, /P1「做登录页」/)
  assert.match(text, /P2「写文档」/)
  assert.match(text, /看眼 P1/)
  assert.match(text, /看眼 P2/)
  assert.match(text, /编号/)
  // 多个待确认不再是「记录坏了」。
  assert.doesNotMatch(text, /这不正常/)
  assert.doesNotMatch(text, /parts\.md/)
})

test('文本把卡住的部分也摊开，而不是让项目静默停住', () => {
  const { state } = twoParts()

  state.requestBlock({ part: 'P1', condition: 'missing-user-input', detail: '缺一个 API key' })
  const { project } = state.status()

  const text = formatStatus(project)

  assert.match(text, /待你处理/)
  assert.match(text, /P1/)
  assert.match(text, /缺一个 API key/)
  assert.match(text, /resolve/)
})

// ── 纯函数 ────────────────────────────────────────────────

test('openDecision 是纯函数：不改传进去的状态，重复算结果一样', () => {
  const { state } = twoParts()

  state.requestBlock({ part: 'P1', condition: 'missing-user-input', detail: '缺 API key' })
  const { project } = state.status()

  const before = JSON.stringify(project)
  const first = openDecision(project)
  const second = openDecision(project)

  assert.equal(JSON.stringify(project), before)
  assert.deepEqual(first, second)
  assert.deepEqual(acceptanceStage(project), acceptanceStage(project))
})

// ── 确认卡片与最近检查：当时的结果 + 声明快照 ────────────────

test('判断型待确认卡带「请你看什么」快照；确认之后最近一次检查仍追溯得到', async () => {
  const { state } = worldStarted({
    acceptance: judged(['界面好看']),
    report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
  })
  state.submitPlan({
    parts: [{ title: '做界面', files: ['src/ui.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  state.approvePlan({ by: 'user' })
  await state.dispatchNext({})
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')

  const { project } = state.status()
  assert.equal(project.decision.kind, 'confirm-part')
  assert.equal(project.decision.checks.length, 1)
  assert.equal(project.decision.checks[0].stateLabel, '待你确认')
  assert.equal(project.decision.checks[0].oldSnapshot, false)
  assert.deepEqual(
    project.decision.checks[0].claims.map((claim) => [claim.label, claim.text]),
    [['请你看什么', '请用户亲眼确认「界面好看」是否成立']],
  )
  assert.match(project.decision.checks[0].note, /不算机械通过/)

  const text = formatStatus(project)
  assert.match(text, /当时检查的结果与声明/)
  assert.match(text, /AC-1 待你确认/)
  assert.match(text, /请你看什么：请用户亲眼确认「界面好看」是否成立/)

  // 确认记录本身不复制 checks；但「最近一次检查」要往回找到待确认那条。
  assert.equal(state.confirmPart({ by: 'user' }).ok, true)
  const after = state.status().project
  assert.equal(after.decision.kind, null)
  assert.equal(after.records.at(-1).status, 'confirmed')
  assert.equal(after.records.at(-1).checks.length, 0, '确认记录本身不复制 checks')

  const detail = projectDetail(after)
  assert.equal(detail.parts[0].latestCheck.status, 'needs-user-verification')
  assert.equal(detail.parts[0].latestCheck.checks[0].stateLabel, '待你确认')
  assert.equal(
    detail.parts[0].latestCheck.checks[0].claims[0].text,
    '请用户亲眼确认「界面好看」是否成立',
  )
})

test('多个部分同时待确认：每个候选各带自己的检查结果与声明快照，不只给第一个', async () => {
  const { state } = worldStarted({
    acceptance: judged(['甲界面好看', '乙界面好看']),
    report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
  })
  state.submitPlan({
    parts: [
      { title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '乙', files: ['b.js'], evidence: 'test', covers: ['AC-2'] },
    ],
  })
  state.approvePlan({ by: 'user' })
  await state.dispatchAll()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  assert.equal(state.verifyPart({ part: 'P2' }).verdict, 'needs-user-verification')

  const { project } = state.status()
  assert.equal(project.decision.kind, 'confirm-part')
  assert.deepEqual(
    project.decision.candidates.map((item) => item.partId),
    ['P1', 'P2'],
  )
  assert.deepEqual(
    project.decision.candidates.map((item) => item.checks[0].claims[0].text),
    [
      '请用户亲眼确认「甲界面好看」是否成立',
      '请用户亲眼确认「乙界面好看」是否成立',
    ],
  )

  const text = formatStatus(project)
  assert.match(text, /请你看什么：请用户亲眼确认「甲界面好看」是否成立/)
  assert.match(text, /请你看什么：请用户亲眼确认「乙界面好看」是否成立/)

  const detail = projectDetail(project)
  assert.deepEqual(
    detail.decision.candidates.map((item) => item.checks[0].claims[0].text),
    project.decision.candidates.map((item) => item.checks[0].claims[0].text),
    '面板与状态说的是同一份材料',
  )
})

test('收尾确认卡与收尾进度都带 AC 检查与整体核对的声明快照', async () => {
  const store = memoryStore()
  const state = createProjectState({
    store,
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => ({
      ok: true,
      report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
    }),
    runVerify: () => ({ ok: true, code: 0, output: 'all ok' }),
  })
  state.startProject({
    name: 'demo',
    goal: '做点事',
    acceptance: checked(['能登录']),
    verify: {
      kind: 'command',
      command: 'node test/run.js',
      proves: '全量用例跑过',
      notProves: '没验证真实界面',
    },
  })
  state.submitPlan({
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  state.approvePlan({ by: 'user' })
  await state.dispatchNext({})
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  assert.equal(state.acceptRun({ summary: '逐条跑过', evidence: ['test：全绿'] }).ok, true)

  const { project } = state.status()
  assert.equal(project.decision.kind, 'confirm-acceptance')
  assert.equal(
    project.decision.checks[0].claims[0].text,
    '命令 check 的退出码是 0（本次假执行器固定通过）',
  )
  assert.equal(project.decision.overall.id, '整体核对')
  assert.equal(project.decision.overall.command, 'node test/run.js')
  assert.deepEqual(
    project.decision.overall.claims.map((claim) => [claim.label, claim.text]),
    [
      ['证明了什么', '全量用例跑过'],
      ['没证明什么', '没验证真实界面'],
    ],
  )
  assert.equal(project.acceptanceStage.checks[0].stateLabel, '通过')
  assert.equal(project.acceptanceStage.overall.command, 'node test/run.js')

  const text = formatStatus(project)
  assert.match(text, /最近一次收尾验收重跑的检查与当时声明/)
  assert.match(text, /整体核对（项目级命令检查，不占 AC 编号）/)
  assert.match(text, /证明了什么：全量用例跑过/)
  assert.match(text, /没证明什么：没验证真实界面/)

  // 面板详情原样带出同一份裁决与收尾进度。
  const detail = projectDetail(project)
  assert.deepEqual(detail.decision, project.decision)
  assert.deepEqual(detail.acceptanceStage, project.acceptanceStage)
})

test('待确认部分作废后：裁决里不再等它，状态文本说清旧结果作废', async () => {
  const clock = manualClock()
  const { store, state } = world({
    now: clock.now,
    runChild: async () => ({
      ok: true,
      report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
    }),
  })
  state.startProject({ name: 'demo', goal: '把界面做出来', acceptance: judged(['界面好看']) })
  state.submitPlan({
    parts: [{ title: '做界面', files: ['ui.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  state.approvePlan({ by: 'user' })
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  assert.equal(state.status().project.decision.kind, 'confirm-part')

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

  const project = state.status().project
  assert.equal(project.decision.kind, null)
  assert.equal(project.acceptancePending, false)
  assert.equal(project.allPartsVerified, false)
  assert.deepEqual(project.stalePending, ['P1'])
  assert.equal(project.partStatus.P1, 'needs-reverify')
  assert.equal(project.acceptanceStage.state, 'none')
  assert.match(formatStatus(project), /旧待确认结果已作废/)
  assert.deepEqual(openDecision(project), project.decision, '纯函数重复算结果一样')
})

test('已确认的收尾结果作废后：收尾进度变成需重跑并带 stale 标记，裁决不再给确认卡', async () => {
  const clock = manualClock()
  const { store, state } = world({
    now: clock.now,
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
  assert.equal(state.acceptRun({ summary: '跑过了', evidence: ['test：全绿'] }).ok, true)
  let project = state.status().project
  assert.equal(project.acceptanceStage.state, 'pending-confirmation')
  assert.equal(project.decision.kind, 'confirm-acceptance')
  const oldChecks = project.acceptanceStage.checks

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

  project = state.status().project
  assert.equal(project.decision.kind, null)
  assert.equal(project.acceptancePending, false)
  assert.equal(project.acceptanceStale, true)
  assert.equal(project.acceptanceStage.state, 'needs-run')
  assert.equal(project.acceptanceStage.stale, true)
  assert.equal(project.acceptanceStage.summary, '跑过了')
  assert.deepEqual(project.acceptanceStage.checks, oldChecks, '旧材料仍带着旧声明快照，只作历史')
  const text = formatStatus(project)
  assert.match(text, /上一轮收尾验收的旧结果已作废/)
  assert.match(text, /重新跑一遍上面的验收标准/)
  assert.deepEqual(acceptanceStage(project), project.acceptanceStage, '纯函数重复算结果一样')
  assert.deepEqual(openDecision(project), project.decision)
})
