import { test } from 'node:test'
import assert from 'node:assert/strict'

import { formatStatus } from '../lib/format.js'
import { projectDetail } from '../lib/panel-data.js'
import { judged } from './fixtures.js'
import { REPORTS, REVIEW, approved, manualClock, twoParts, world, writeRecords } from './world.js'

/**
 * 同一份判定必须只有一套话：裁决（decision.js）与状态机的闸门都走 `waitingOf`。
 *
 * 以前这里有两套：面板按记录判「有东西在等」，派分按自己的 filter 判「可以派」。
 * 漂移的后果是——面板说有东西在等，用户点进去却派得动；或反过来，用户以为没事，
 * 派分一次次被同一个理由挡住。这两条用例把两边钉在一起。
 */

test('阻塞：裁决说要解除，派分也拒绝并说「报了阻塞」', async () => {
  const { state } = approved({ runChild: async () => ({ ok: true, report: REPORTS.blocked }) })
  await state.dispatchNext({})

  const { project } = state.status()
  assert.equal(project.decision.kind, 'unblock')
  assert.equal(project.decision.partId, 'P1')

  const next = state.nextPart()
  assert.equal(next.ok, false, '有部分在等用户时不该还能派')
  assert.match(next.problem, /报了阻塞/)
})

test('待确认：裁决说说要确认，派分也拒绝并说「等你确认」', async () => {
  const { state } = approved({ runChild: async () => ({ ok: true, report: REPORTS.pending }) })
  await state.dispatchNext({})

  const { project } = state.status()
  assert.equal(project.decision.kind, 'confirm-part')
  assert.equal(project.decision.partId, 'P1')

  const next = state.nextPart()
  assert.equal(next.ok, false)
  assert.match(next.problem, /等你确认/)
})

test('多个部分同时在等确认：裁决逐条列候选，状态机要求指名 —— 两边说的是同一件事', () => {
  const { state, store } = twoParts()
  // 两个部分都停在「待确认」：正常情形，必须一次处理一个。
  writeRecords(store, [
    { partId: 'P1', status: 'needs-user-verification', summary: '甲好了' },
    { partId: 'P2', status: 'needs-user-verification', summary: '乙好了' },
  ])

  const { project } = state.status()
  assert.equal(project.decision.kind, 'confirm-part')
  assert.deepEqual(
    project.decision.candidates.map((item) => item.partId),
    ['P1', 'P2'],
  )

  const decide = state.confirmPart({ by: 'user' })
  assert.equal(decide.ok, false)
  // 不带编号不再当成「记录坏了」：逐条列出编号、要求指名。
  assert.match(decide.problem, /多个部分同时等你确认/)
  assert.match(decide.problem, /P1、P2/)
  assert.doesNotMatch(decide.problem, /这不正常|parts\.md/)

  // 带编号立刻能往下走 —— 两个面不是各说各的。
  assert.equal(state.confirmPart({ by: 'user', part: 'P2' }).ok, true)
  const after = state.status().project
  assert.equal(after.decision.kind, 'confirm-part')
  assert.equal(after.decision.partId, 'P1')
})

test('多个部分同时待确认：状态文本与面板候选带的是同一份检查结果与声明快照', async () => {
  const { state } = approved({
    acceptance: judged(['甲界面好看', '乙界面好看']),
    parts: [
      { title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '乙', files: ['b.js'], evidence: 'test', covers: ['AC-2'] },
    ],
    runChild: async () => ({
      ok: true,
      report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
    }),
  })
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
  for (const claim of [
    '请你看什么：请用户亲眼确认「甲界面好看」是否成立',
    '请你看什么：请用户亲眼确认「乙界面好看」是否成立',
  ]) {
    assert.ok(text.includes(claim), `状态文本要带：${claim}`)
  }

  const detail = projectDetail(project)
  assert.deepEqual(
    detail.decision.candidates.map((item) => item.checks),
    project.decision.candidates.map((item) => item.checks),
    '面板与状态读同一份候选材料',
  )
})

test('待确认部分作废后：裁决不再等它，派分也能重新派它 —— 两边说的是同一件事', async () => {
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
  assert.equal(state.nextPart().ok, false, '在等确认时不该还能派')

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
  assert.equal(project.decision.alsoWaiting, 0)
  assert.deepEqual(project.stalePending, ['P1'])
  const next = state.nextPart()
  assert.equal(next.ok, true, next.problem)
  assert.equal(next.part.id, 'P1')
})

test('两块活同时待确认、只改一条声明并重批：受影响的作废，另一块照常等确认 —— 裁决 / 派分 / 状态 / 面板说同一件事', async () => {
  const clock = manualClock()
  const { store, state } = approved({
    now: clock.now,
    acceptance: judged(['甲界面好看', '乙界面好看']),
    parts: [
      { title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '乙', files: ['b.js'], evidence: 'test', covers: ['AC-2'] },
    ],
    preRun: false,
  })
  await state.dispatchAll()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  assert.equal(state.verifyPart({ part: 'P2' }).verdict, 'needs-user-verification')
  let project = state.status().project
  assert.deepEqual(project.decision.candidates.map((item) => item.partId), ['P1', 'P2'])

  clock.tick()
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '请用户亲眼确认「甲界面好看」是否成立',
        '请用户亲眼确认「甲界面好看」且重点突出',
      ),
  })
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)

  project = state.status().project
  assert.deepEqual(project.stalePending, ['P1'], '只有覆盖改过那条标准的部分作废')
  assert.equal(project.partStatus.P1, 'needs-reverify')
  assert.equal(project.partStatus.P2, 'needs-user-verification', '没改到的那块照常等确认')
  // 裁决不再列作废的 P1；留下的唯一候选是没改到的 P2，带的是 P2 自己的材料。
  assert.equal(project.decision.kind, 'confirm-part')
  assert.equal(project.decision.candidates, undefined, '只剩一个候选时仍走旧的扁平形状')
  assert.equal(project.decision.partId, 'P2')
  assert.equal(project.decision.checks[0].claims[0].text, '请用户亲眼确认「乙界面好看」是否成立')

  const text = formatStatus(project)
  assert.match(text, /旧待确认结果已作废：P1/)
  assert.match(text, /待你确认：\n  P2「乙」/)
  assert.doesNotMatch(text, /待你确认：\n  P1「甲」/)

  // 面板详情拿的是同一个裁决：P1 标作废，P2 仍可确认。
  let detail = projectDetail(project)
  assert.equal(detail.decision.kind, 'confirm-part')
  assert.equal(detail.decision.partId, 'P2')
  assert.equal(detail.parts[0].stale, true)
  assert.equal(detail.parts[1].stale, false)
  assert.equal(detail.parts[1].status, 'needs-user-verification')

  // 派分被留下的 P2 挡住，而不是不再把 P2 当成在等用户。
  let next = state.nextPart()
  assert.equal(next.ok, false)
  assert.match(next.problem, /部分 P2.*等你确认/)

  // 旧材料仍然不能点头：P1 的确认被拒，状态不动；P2 的确认照常成立。
  const refused = state.confirmPart({ by: 'user', part: 'P1' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /旧待确认结果已作废/)
  assert.equal(state.status().project.partStatus.P2, 'needs-user-verification', '拒绝不改状态')
  assert.equal(state.confirmPart({ by: 'user', part: 'P2' }).ok, true)
  project = state.status().project
  assert.equal(project.verified.has('P2'), true)
  assert.equal(project.verified.has('P1'), false, '作废的 P1 不能借 P2 的确认绕过重验')

  // 重验 P1：新结果带新声明快照，旧作废状态清掉，再确认才补齐。
  clock.tick()
  next = state.nextPart()
  assert.equal(next.ok, true, next.problem)
  assert.equal(next.part.id, 'P1')
  await state.dispatchNext()
  clock.tick()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  project = state.status().project
  assert.deepEqual(project.stalePending, [])
  assert.equal(project.decision.kind, 'confirm-part')
  assert.equal(project.decision.partId, 'P1')
  assert.equal(project.decision.checks[0].claims[0].text, '请用户亲眼确认「甲界面好看」且重点突出')
  detail = projectDetail(project)
  assert.equal(detail.parts[0].stale, false)
  assert.equal(state.confirmPart({ by: 'user', part: 'P1' }).ok, true)
  project = state.status().project
  assert.equal(project.allPartsVerified, true)
  assert.equal([...project.verified].sort().join(','), 'P1,P2')
})
