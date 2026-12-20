import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createProjectState } from '../lib/project-state.js'
import { formatStatus } from '../lib/format.js'
import { memoryStore } from './memory-store.js'
import { REVIEW, manualClock, world } from './world.js'
import { checked } from './fixtures.js'

const AT = '2026-11-23T06:00:00.000Z'

const DONE = {
  ok: true,
  report: { status: 'done', summary: '做完了', evidence: ['test：check 通过'], review: REVIEW },
}

/** 部分验收时检查过；收尾时可以换成 fail，模拟「合起来跑就崩」。 */
function scenario({ verify = null, now } = {}) {
  const control = { code: 0 }
  const store = memoryStore()
  const state = world({
    store,
    ...(now ? { now } : {}),
    runCommand: () => ({
      code: control.code,
      output: control.code === 0 ? 'ok' : '断言失败',
    }),
    runChild: async () => DONE,
  }).state

  state.startProject({
    name: 'demo',
    goal: '把登录做出来',
    acceptance: checked(['能登录']),
    ...(verify ? { verify } : {}),
  })
  state.submitPlan({ parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }] })
  state.approvePlan({ by: 'user' })

  return { store, state, control }
}

async function finishPart(state) {
  await state.dispatchNext()
  state.verifyPart({ part: 'P1' })
}

test('收尾验收会重跑全部标准的检查，过了才进待用户验收', async () => {
  const { store, state } = scenario()
  await finishPart(state)

  const result = state.acceptRun({ summary: 'AC-1 跑过' })

  assert.equal(result.ok, true)
  const recorded = store.read('demo').acceptanceRun
  assert.match(recorded, /### 检查/)
  assert.match(recorded, /AC-1 通过/)
})

test('收尾时检查没过就不留任何待验收记录', async () => {
  const { store, state, control } = scenario()
  await finishPart(state)

  // 每个部分单独都过了，合起来再跑却崩了 —— 这正是收尾要抓的。
  control.code = 1
  const result = state.acceptRun({ summary: 'AC-1 跑过' })

  assert.equal(result.ok, false)
  assert.match(result.problem, /收尾验收没通过/)
  assert.match(result.problem, /AC-1/)
  assert.ok(!store.read('demo').acceptanceRun, '失败不该留下待验收记录')

  const { project } = state.status('demo')
  assert.equal(project.allDone, false)
})

test('收尾通过后仍要用户点头才算完成', async () => {
  const { state } = scenario()
  await finishPart(state)
  state.acceptRun({ summary: 'AC-1 跑过' })

  assert.equal(state.status('demo').project.allDone, false)

  const accepted = state.acceptProject({ by: 'user' })
  assert.equal(accepted.ok, true)
  assert.equal(state.status('demo').project.allDone, true)
})

test('收尾检查失败时，模型不能靠一句「我做过了」把它变成通过', async () => {
  const { state, control } = scenario()
  await finishPart(state)

  control.code = 1
  const result = state.acceptRun({
    summary: '我看着都对',
    evidence: ['command：我确认过了'],
  })

  assert.equal(result.ok, false)
  assert.equal(state.status('demo').project.allDone, false)
})

// ── 收尾验收的证据快照：AC 检查与整体核对各自固定当时的声明 ──

const OVERALL = {
  kind: 'command',
  command: 'check',
  proves: '整体核对：命令 check 跑完且退出码 0',
  notProves: '整体核对没验证真实界面',
}
const AC_CLAIMS = {
  kind: 'machine',
  proves: '命令 check 的退出码是 0（本次假执行器固定通过）',
  notProves: '没有覆盖命令 check 之外的其它行为',
}

test('收尾记录保存重跑 AC 检查的声明快照，并单独保存整体核对的结果与声明', async () => {
  const { store, state } = scenario({ verify: OVERALL })
  await finishPart(state)

  const acceptedRun = state.acceptRun({ summary: 'AC-1 跑过', evidence: ['test：全绿'] })
  assert.equal(acceptedRun.ok, true, acceptedRun.problem)

  const raw = store.read('demo').acceptanceRun
  assert.match(raw, /### 整体核对/)
  assert.match(raw, /  - 命令：check/)
  assert.match(raw, /  - 结果：通过（退出码 0）/)
  assert.match(raw, /  - 证明了什么：整体核对：命令 check 跑完且退出码 0/)
  assert.match(raw, /  - 没证明什么：整体核对没验证真实界面/)

  const { project } = state.status()
  const record = project.acceptanceRun.at(-1)
  assert.deepEqual(record.checks.map((item) => item.id), ['AC-1'], '整体核对不冒充 AC 检查')
  assert.deepEqual(record.checks[0].snapshot, AC_CLAIMS)
  assert.deepEqual(record.overall, {
    command: 'check',
    ok: true,
    code: 0,
    snapshot: { kind: 'machine', proves: OVERALL.proves, notProves: OVERALL.notProves },
  })

  // 收尾确认卡与收尾进度都拿着这份材料。
  assert.equal(project.decision.kind, 'confirm-acceptance')
  assert.deepEqual(project.decision.checks.map((item) => item.id), ['AC-1'])
  assert.deepEqual(project.decision.checks[0].claims, [
    { key: 'proves', label: '证明了什么', text: AC_CLAIMS.proves, missing: false },
    { key: 'notProves', label: '没证明什么', text: AC_CLAIMS.notProves, missing: false },
  ])
  assert.equal(project.decision.overall.id, '整体核对')
  assert.equal(project.decision.overall.command, 'check')
  assert.equal(project.decision.overall.stateLabel, '通过')
  assert.deepEqual(
    project.decision.overall.claims.map((claim) => [claim.label, claim.text]),
    [
      ['证明了什么', OVERALL.proves],
      ['没证明什么', OVERALL.notProves],
    ],
  )
  assert.equal(project.acceptanceStage.checks.length, 1)
  assert.equal(project.acceptanceStage.overall.command, 'check')
})

test('旧收尾记录缺快照 / 缺整体核对字段仍可读：明确标旧记录，不回填', async () => {
  const { store, state } = scenario({ verify: OVERALL })
  await finishPart(state)
  store.write('demo', {
    acceptanceRun: [
      '# 部分记录',
      '',
      `## [AC] 第 1 次 · ${AT}`,
      '',
      '- 状态：needs-user-verification',
      '',
      '### 摘要',
      '',
      '  跑过了',
      '',
      '### 证据',
      '',
      '  - test：全绿',
      '',
      '### 检查',
      '',
      '  - AC-1 通过：命令 check → 退出码 0（期望 0）',
      '    输出：ok',
      '',
    ].join('\n'),
  })

  const { project } = state.status()
  assert.equal(project.acceptancePending, true)
  const record = project.acceptanceRun.at(-1)
  assert.equal(record.checks[0].snapshot, null)
  assert.equal(record.overall, null)

  assert.equal(project.decision.kind, 'confirm-acceptance')
  assert.equal(project.decision.checks[0].oldSnapshot, true)
  assert.equal(project.decision.checks[0].claims[0].text, '旧记录未保存检查声明')
  assert.equal(project.decision.overall, null, '旧记录没有整体核对字段，不编造一条')

  const text = formatStatus(project)
  const section = text.slice(text.indexOf('收尾验收：'))
  assert.match(section, /AC-1 通过/)
  assert.match(section, /旧记录未保存检查声明/)
  assert.doesNotMatch(section, /本次通过：检查证明的是/, '旧记录没有快照，不能拿当前声明说它证明了什么')
})

test('收尾确认卡与状态带齐整体核对的命令、结果和两项声明；确认后仍看得到', async () => {
  const { state } = scenario({ verify: OVERALL })
  await finishPart(state)
  state.acceptRun({ summary: 'AC-1 跑过' })

  const pending = state.status('demo').project
  const text = formatStatus(pending)
  const section = text.slice(text.indexOf('收尾验收：'))
  assert.match(section, /最近一次收尾验收重跑的检查与当时声明/)
  assert.match(section, /AC-1 通过/)
  assert.match(section, /证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）/)
  assert.match(section, /整体核对（项目级命令检查，不占 AC 编号）/)
  assert.match(section, /整体核对 通过/)
  assert.match(section, /证明了什么：整体核对：命令 check 跑完且退出码 0/)
  assert.match(section, /没证明什么：整体核对没验证真实界面/)
  assert.match(section, /明细：命令 check → 退出码 0（通过）/)

  assert.equal(state.acceptProject({ by: 'user' }).ok, true)
  const done = state.status('demo').project
  assert.equal(done.acceptanceStage.state, 'done')
  assert.equal(done.acceptanceStage.checks.length, 1)
  assert.equal(done.acceptanceStage.overall.command, 'check')
  const doneText = formatStatus(done)
  assert.match(doneText, /已确认 —— 项目完成/)
  assert.match(doneText, /整体核对 通过/)
})

test('整体核对改后重批：待确认的收尾验收旧结果作废，重跑后新结果带新整体核对快照', async () => {
  const clock = manualClock()
  const { store, state } = scenario({ verify: OVERALL, now: clock.now })
  await finishPart(state)
  assert.equal(state.acceptRun({ summary: 'AC-1 跑过', evidence: ['test：全绿'] }).ok, true)
  let project = state.status().project
  assert.equal(project.decision.kind, 'confirm-acceptance')
  const old = project.acceptanceRun.at(-1)
  assert.equal(old.overall.snapshot.notProves, '整体核对没验证真实界面')

  clock.tick()
  store.write('demo', {
    project: store
      .read('demo')
      .project.replace(
        `没证明什么：${OVERALL.notProves}`,
        '没证明什么：没验证真实浏览器里的点击',
      ),
  })
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)

  project = state.status().project
  assert.equal(project.verifyPending, false)
  assert.equal(project.acceptanceStale, true)
  assert.equal(project.acceptancePending, false)
  assert.equal(project.decision.kind, null)
  assert.equal(project.allDone, false)
  assert.equal(project.acceptanceStage.state, 'needs-run')
  assert.equal(project.acceptanceStage.stale, true)
  assert.equal(project.verified.has('P1'), true, '整体核对改动不自动作废已通过的部分')
  const refused = state.acceptProject({ by: 'user' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /旧结果已作废/)
  assert.match(refused.problem, /manager_accept/)
  const text = formatStatus(project)
  assert.match(text, /上一轮收尾验收的旧结果已作废/)
  assert.match(text, /整体核对（项目级命令检查，不占 AC 编号）（旧结果，已作废，仅作历史）/)

  clock.tick()
  assert.equal(state.acceptRun({ summary: '重跑过了', evidence: ['test：全绿'] }).ok, true)
  project = state.status().project
  assert.equal(project.decision.kind, 'confirm-acceptance')
  assert.equal(project.acceptanceStale, false)
  const runs = project.acceptanceRun.filter(
    (record) => record.status === 'needs-user-verification' && record.overall,
  )
  assert.equal(runs.length, 2, '旧收尾记录仍在，新收尾另记一条')
  assert.equal(runs[0].overall.snapshot.notProves, '整体核对没验证真实界面')
  assert.equal(runs[1].overall.snapshot.notProves, '没验证真实浏览器里的点击')
  assert.equal(state.acceptProject({ by: 'user' }).ok, true)
  assert.equal(state.status().project.allDone, true)
})

test('已确认完成的项目：整体核对改过并重批后不再算完成，必须重跑收尾再确认', async () => {
  const clock = manualClock()
  const { store, state } = scenario({ verify: OVERALL, now: clock.now })
  await finishPart(state)
  assert.equal(state.acceptRun({ summary: 'AC-1 跑过', evidence: ['test：全绿'] }).ok, true)
  assert.equal(state.acceptProject({ by: 'user' }).ok, true)
  assert.equal(state.status().project.allDone, true)

  clock.tick()
  store.write('demo', {
    project: store
      .read('demo')
      .project.replace(
        `没证明什么：${OVERALL.notProves}`,
        '没证明什么：没验证真实浏览器里的点击',
      ),
  })
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)

  let project = state.status().project
  assert.equal(project.verifyPending, false)
  assert.equal(project.allDone, false, '旧收尾确认不能再给新声明背书')
  assert.equal(project.acceptanceStale, true)
  assert.equal(project.acceptancePending, false)
  assert.equal(project.acceptanceStage.state, 'needs-run')
  assert.equal(project.acceptanceStage.stale, true)
  assert.equal(project.decision.kind, null)
  assert.equal(project.phase, 'acceptance')
  assert.match(formatStatus(project), /阶段：待收尾验收/)
  const refused = state.acceptProject({ by: 'user' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /旧结果已作废/)

  clock.tick()
  assert.equal(state.acceptRun({ summary: '重新跑过', evidence: ['test：全绿'] }).ok, true)
  assert.equal(state.acceptProject({ by: 'user' }).ok, true)
  assert.equal(state.status().project.allDone, true)
})
