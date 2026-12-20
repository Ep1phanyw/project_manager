import { test } from 'node:test'
import assert from 'node:assert/strict'

import { registerCommand } from '../lib/command.js'
import { formatStatus } from '../lib/format.js'
import { createProjectState } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'
import { checked, judged } from './fixtures.js'
import { REVIEW, approved, manualClock, world } from './world.js'

const AT = '2026-11-23T06:00:00.000Z'

const NEEDS_LOOK = {
  ok: true,
  report: {
    status: 'needs-user-verification',
    summary: '登录页改好了，请看一眼风格对不对',
    evidence: ['artifact：/tmp/login.png', 'command：npm run dev 起得来'],
  },
}

const DONE_REPORT = {
  ok: true,
  report: {
    status: 'done',
    summary: '登录页做完了',
    evidence: ['test：node --test 全绿（12 条）'],
    review: REVIEW,
  },
}

function scenario(responses = [NEEDS_LOOK], { now } = {}) {
  return approved({
    ...(now ? { now } : {}),
    goal: '把登录流程做出来',
    acceptance: checked(['能登录']),
    parts: [
      { title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '接后端', dependsOn: ['P1'], files: ['src/api.js'], evidence: 'test', covers: ['AC-1'] },
    ],
    runChild: async () => responses.shift() ?? NEEDS_LOOK,
  })
}

/**
 * 只装 /manager 这个命令，把状态机直接交给它。
 * 命令层只负责把用户这次裁决转给状态机、把状态机的回话交回去。
 */
function commandFor(state) {
  let registered = null
  registerCommand({
    ctx: {
      commands: {
        register: (definition) => {
          registered = definition
          return () => {}
        },
      },
      effect: (callback) => callback(),
    },
    stateFor: async () => state,
    deps: {
      doctorReport: async () => '',
      bootstrap: async () => ({ kind: 'success', text: '' }),
      listProjects: async () => [],
      commandName: 'manager',
      arming: { arm() {}, isArmed: () => true },
      notifyDecision: async () => ({ mode: 'sent' }),
    },
  })
  return registered
}

test('子对话报「待确认」时项目停下，不派下一部分', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  const next = state.nextPart()

  assert.equal(next.ok, false)
  assert.match(next.problem, /等你确认|待确认/)
})

test('停下时材料摊给用户看：摘要与证据都在', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  const text = formatStatus(state.status().project)

  assert.match(text, /待你确认/)
  assert.match(text, /风格对不对/)
  assert.match(text, /login\.png/)
})

test('用户确认前这一部分不算完成，依赖它的部分派不出去', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  assert.equal(state.nextPart().ok, false)
  assert.equal(state.status().project.verified.size, 0)
})

test('用户确认后这一部分算完成，循环继续', async () => {
  const { state } = scenario([NEEDS_LOOK, DONE_REPORT])
  await state.dispatchNext()

  const confirmed = state.confirmPart({ by: 'user', part: 'P1' })
  assert.equal(confirmed.ok, true)

  const { project } = state.status()
  assert.equal(project.partStatus.P1, 'confirmed')
  assert.equal(project.verified.has('P1'), true)

  const next = state.nextPart()
  assert.equal(next.ok, true)
  assert.equal(next.part.id, 'P2')
})

test('用户确认可以不写说明，会记一句默认的', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  const result = state.confirmPart({ by: 'user', part: 'P1' })

  assert.equal(result.ok, true)
  assert.match(state.status().project.records.at(-1).summary, /用户确认/)
})

test('模型侧不能替用户确认', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  const result = state.confirmPart({ by: 'model', part: 'P1', reason: '我看着行' })

  assert.equal(result.ok, false)
  assert.match(result.problem, /用户/)
  assert.equal(state.status().project.partStatus.P1, 'needs-user-verification')
})

test('用户拒绝时这一部分回到可重派，并记下理由', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  const declined = state.declinePart({ by: 'user', part: 'P1', reason: '风格和设计稿不一致' })
  assert.equal(declined.ok, true)

  const { project } = state.status()
  assert.equal(project.partStatus.P1, 'declined')
  assert.match(project.records.at(-1).summary, /设计稿/)

  const next = state.nextPart()
  assert.equal(next.ok, true)
  assert.equal(next.part.id, 'P1')
})

test('用户拒绝也必须写理由', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  const result = state.declinePart({ by: 'user', part: 'P1', reason: '  ' })

  assert.equal(result.ok, false)
  assert.match(result.problem, /理由/)
})

test('没有待确认的部分时确认被拒', () => {
  const { state } = scenario()

  const result = state.confirmPart({ by: 'user', part: 'P1', reason: '看了' })

  assert.equal(result.ok, false)
  assert.match(result.problem, /待确认|回报/)
})

test('已经确认过的部分不能再确认', async () => {
  const { state } = scenario()
  await state.dispatchNext()
  state.confirmPart({ by: 'user', part: 'P1', reason: '看过' })

  const again = state.confirmPart({ by: 'user', part: 'P1', reason: '再看一次' })

  assert.equal(again.ok, false)
})

test('有部分在等确认时不能改计划 —— 改计划不能跳过用户', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  const result = state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })

  assert.equal(result.ok, false)
  assert.match(result.problem, /等你确认/)
})

test('停下的原因也能在状态文本里看到', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  const text = formatStatus(state.status().project)

  assert.match(text, /待你确认/)
  assert.match(text, /风格/)
})

test('覆盖的检查 / 声明改了还没批准：旧待确认不能先点头，新声明不能提前参与判定', async () => {
  const { store, state } = scenario()
  await state.dispatchNext()
  assert.equal(state.status().project.decision.kind, 'confirm-part')

  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '- 证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）',
        '- 证明了什么：命令 check 的退出码是 0，且输出里有通过字样',
      ),
  })
  const project = state.status().project
  assert.deepEqual(project.pendingCriteria, ['AC-1'])

  const refused = state.confirmPart({ by: 'user', part: 'P1' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /还没批准/)
  assert.match(refused.problem, /AC-1/)
  assert.equal(state.status().project.partStatus.P1, 'needs-user-verification', '拒绝不改状态')
})

test('改声明并重批后：旧待确认确认被拒，重新派分并验收后旧材料不再作数', async () => {
  const clock = manualClock()
  const { store, state } = scenario([NEEDS_LOOK, DONE_REPORT], { now: clock.now })
  await state.dispatchNext()
  assert.equal(state.status().project.decision.kind, 'confirm-part')

  clock.tick()
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '- 证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）',
        '- 证明了什么：命令 check 的退出码是 0，且输出里有通过字样',
      ),
  })
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)

  let project = state.status().project
  assert.deepEqual(project.stalePending, ['P1'])
  assert.equal(project.decision.kind, null)
  assert.equal(project.partStatus.P1, 'needs-reverify')
  const refused = state.confirmPart({ by: 'user', part: 'P1' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /旧待确认结果已作废/)
  assert.match(refused.problem, /重新派分并验收/)
  assert.match(formatStatus(project), /旧待确认结果已作废/)

  clock.tick()
  const next = state.nextPart()
  assert.equal(next.ok, true, next.problem)
  assert.equal(next.part.id, 'P1')
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  project = state.status().project
  assert.equal(project.verified.has('P1'), true)
  assert.equal(project.partStatus.P1, 'accepted')
  assert.deepEqual(project.stalePending, [])
})

test('命令路径同样拒绝旧材料：/manager confirm 与 /manager accept 回的是状态机原话', async () => {
  // /manager confirm：待确认部分的旧材料作废后，旧结果不能再点头。
  const clock = manualClock()
  const pending = scenario([NEEDS_LOOK], { now: clock.now })
  await pending.state.dispatchNext()
  assert.equal(pending.state.status().project.decision.kind, 'confirm-part')

  clock.tick()
  pending.store.write('demo', {
    acceptance: pending.store
      .read('demo')
      .acceptance.replace(
        '- 证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）',
        '- 证明了什么：命令 check 的退出码是 0，且输出里有通过字样',
      ),
  })
  assert.equal(pending.state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)

  const confirmCommand = commandFor(pending.state)
  const refusedConfirm = await confirmCommand.handler({
    rawInput: 'confirm P1',
    agent: { id: 'command-session-pending' },
  })
  assert.equal(refusedConfirm.kind, 'error')
  assert.match(refusedConfirm.text, /部分 P1 的旧待确认结果已作废/)
  assert.match(refusedConfirm.text, /重新派分并验收/)
  assert.equal(
    pending.state.status().project.partStatus.P1,
    'needs-reverify',
    '命令路径的拒绝不改状态',
  )

  // /manager accept：收尾验收旧结果作废后，旧结论不能再确认。
  const second = manualClock()
  const finishing = world({ now: second.now, runChild: async () => DONE_REPORT })
  finishing.state.startProject({
    name: 'demo',
    goal: '把登录做出来',
    acceptance: judged(['界面好看']),
  })
  finishing.state.submitPlan({
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  assert.equal(finishing.state.approvePlan({ by: 'user' }).ok, true)
  await finishing.state.dispatchNext()
  assert.equal(finishing.state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  assert.equal(finishing.state.confirmPart({ by: 'user', part: 'P1' }).ok, true)
  assert.equal(finishing.state.acceptRun({ summary: '逐条跑过', evidence: ['test：全绿'] }).ok, true)

  second.tick()
  finishing.store.write('demo', {
    acceptance: finishing.store
      .read('demo')
      .acceptance.replace(
        '请用户亲眼确认「界面好看」是否成立',
        '请用户亲眼确认「界面好看」且重点突出',
      ),
  })
  assert.equal(finishing.state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)

  const acceptCommand = commandFor(finishing.state)
  const refusedAccept = await acceptCommand.handler({
    rawInput: 'accept',
    agent: { id: 'command-session-accept' },
  })
  assert.equal(refusedAccept.kind, 'error')
  assert.match(refusedAccept.text, /上一轮收尾验收的旧结果已作废/)
  assert.match(refusedAccept.text, /重新跑一遍收尾验收/)
  assert.equal(finishing.state.status().project.allDone, false)
})
