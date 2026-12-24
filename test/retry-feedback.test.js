import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createProjectState } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'
import { REVIEW, approved } from './world.js'

const AT = '2026-11-23T06:00:00.000Z'

const DONE = {
  ok: true,
  report: { status: 'done', summary: '做完了', evidence: ['test：check-a 通过'], review: REVIEW },
}

const TWO = [
  {
    text: '甲能跑',
    check: {
      kind: 'command',
      command: 'check-a',
      expectExit: 0,
      allowEmptyOutput: true,
      proves: '命令 check-a 的退出码是 0',
      notProves: '没有覆盖命令 check-a 之外的其它行为',
    },
  },
  {
    text: '乙能跑',
    check: {
      kind: 'command',
      command: 'check-b',
      expectExit: 0,
      allowEmptyOutput: true,
      proves: '命令 check-b 的退出码是 0',
      notProves: '没有覆盖命令 check-b 之外的其它行为',
    },
  },
]

/** 哪条命令该失败，由测试随时改 —— 这样两次失败的「集合」可以特意做成不同。 */
function scenario(failing = ['check-a']) {
  const control = { failing: new Set(failing) }
  const prompts = []
  const store = memoryStore()

  const state = createProjectState({
    runCommand: (command) => ({
      code: control.failing.has(command) ? 1 : 0,
      output: control.failing.has(command) ? `${command} 断言失败` : `${command} 通过`,
    }),
    store,
    now: () => Date.parse(AT),
    runChild: async (task) => {
      prompts.push(task.prompt)
      return DONE
    },
  })

  state.startProject({ name: 'demo', goal: '把甲和乙做出来', acceptance: TWO })
  state.submitPlan({
    parts: [
      { title: '一起做', files: ['src/both.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] },
    ],
  })
  state.approvePlan({ by: 'user' })

  return { store, state, control, prompts }
}

const PENDING = {
  ok: true,
  report: {
    status: 'needs-user-verification',
    summary: '界面改好了，请看一眼',
    evidence: ['artifact：/tmp/login.png'],
  },
}

const REASON = '按钮太小，改大一点'

/** 派分 → 子对话报待确认 → 用户打回 → 重派：这一段就是打回理由回传的主路径。 */
function declineScenario({ parts, acceptance } = {}) {
  const prompts = []
  const built = approved({
    acceptance: acceptance ?? TWO,
    parts: parts ?? [
      { title: '做界面', files: ['src/ui.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] },
    ],
    runChild: async (task) => {
      prompts.push(task.prompt)
      return PENDING
    },
  })

  return { ...built, prompts }
}

test('重派提示词里带着用户打回的原话', async () => {
  const { state, prompts } = declineScenario()

  await state.dispatchNext()
  const declined = state.declinePart({ by: 'user', part: 'P1', reason: REASON })
  assert.equal(declined.ok, true, declined.problem)

  await state.dispatchNext()

  assert.doesNotMatch(prompts[0], /上一轮用户打回/)
  assert.match(prompts[1], /上一轮用户打回，原话：按钮太小，改大一点/)
})

test('没有打回记录时不多出那一段', async () => {
  const { state, prompts } = scenario()

  await state.dispatchNext()
  state.verifyPart({ part: 'P1' })
  await state.dispatchNext()

  assert.match(prompts[1], /上一轮这里没过/)
  assert.doesNotMatch(prompts[1], /上一轮用户打回/)
})

test('打回原话与检查没过的明细并列出现，不互相覆盖', async () => {
  const mixed = [
    {
      text: '甲能跑',
      check: {
        kind: 'command',
        command: 'check-a',
        expectExit: 0,
        allowEmptyOutput: true,
        proves: '命令 check-a 的退出码是 0',
        notProves: '没有覆盖命令 check-a 之外的其它行为',
      },
    },
    { text: '风格对', check: { kind: 'judgement', lookFor: '用户亲眼确认风格对' } },
  ]
  const control = { failing: new Set(['check-a']) }
  const prompts = []

  const { state } = approved({
    acceptance: mixed,
    parts: [
      { title: '一起做', files: ['src/both.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] },
    ],
    runCommand: (command) => ({
      code: control.failing.has(command) ? 1 : 0,
      output: control.failing.has(command) ? `${command} 断言失败` : 'ok',
    }),
    runChild: async (task) => {
      prompts.push(task.prompt)
      return DONE
    },
  })

  await state.dispatchNext()
  state.verifyPart({ part: 'P1' }) // 第 1 轮：命令检查没过 → 打回

  control.failing = new Set()
  await state.dispatchNext()
  const pending = state.verifyPart({ part: 'P1' }) // 第 2 轮：检查全过，但覆盖判断型 → 待确认
  assert.equal(pending.ok, true, pending.problem)
  assert.equal(pending.verdict, 'needs-user-verification')

  const declined = state.declinePart({ by: 'user', part: 'P1', reason: '风格还是不对' })
  assert.equal(declined.ok, true, declined.problem)

  await state.dispatchNext()

  assert.match(prompts[2], /上一轮这里没过/)
  assert.match(prompts[2], /AC-1：命令 check-a → 退出码 1/)
  assert.match(prompts[2], /上一轮用户打回，原话：风格还是不对/)
})

test('打回原话只带给被打回的那个部分', async () => {
  const { state, prompts } = declineScenario({
    acceptance: [TWO[0]],
    parts: [
      { title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '乙', files: ['b.js'], evidence: 'test', covers: ['AC-1'] },
    ],
  })

  await state.dispatchNext()
  state.declinePart({ by: 'user', part: 'P1', reason: REASON })
  await state.dispatchNext()
  assert.match(prompts[1], /上一轮用户打回，原话：按钮太小，改大一点/)

  // P1 重派时仍报待确认，这里直接确认它，再派 P2。
  state.confirmPart({ by: 'user', part: 'P1' })
  await state.dispatchNext()

  assert.match(prompts[2], /部分编号：P2/)
  assert.doesNotMatch(prompts[2], /上一轮用户打回/)
})

test('打回理由仍落在记录的「### 理由」里：没有为提示词另加状态字段', async () => {
  const { store, state } = declineScenario()

  await state.dispatchNext()
  state.declinePart({ by: 'user', part: 'P1', reason: REASON })

  const raw = store.read('demo').parts
  assert.match(raw, /- 状态：declined/)
  assert.match(raw, /### 理由/)
  assert.match(raw, /按钮太小，改大一点/)
})

test('下一次派分的任务描述里带着上一轮没过的地方与原始输出', async () => {
  const { state, prompts } = scenario()

  await state.dispatchNext()
  assert.doesNotMatch(prompts[0], /上一轮这里没过/)

  state.verifyPart({ part: 'P1' })
  await state.dispatchNext()

  assert.match(prompts[1], /上一轮这里没过/)
  assert.match(prompts[1], /AC-1：命令 check-a → 退出码 1/)
  assert.match(prompts[1], /check-a 断言失败/)
  assert.doesNotMatch(prompts[1], /AC-2：命令 check-b/)
})

test('两次打回的未通过集合相同 → 自动进入阻塞', async () => {
  const { state } = scenario(['check-a'])

  await state.dispatchNext()
  state.verifyPart({ part: 'P1' })
  await state.dispatchNext()
  const second = state.verifyPart({ part: 'P1' })

  assert.equal(second.ok, true)
  assert.equal(second.blocked, true)
  assert.deepEqual(second.failures, ['AC-1'])
  assert.equal(state.status().project.partStatus.P1, 'blocked')
})

test('两次打回的集合不同 → 不按「重复失败」判阻塞', async () => {
  const { state, control } = scenario(['check-a'])

  await state.dispatchNext()
  state.verifyPart({ part: 'P1' })

  control.failing = new Set(['check-b'])
  await state.dispatchNext()
  const second = state.verifyPart({ part: 'P1' })

  assert.equal(second.ok, true)
  assert.equal(second.blocked, undefined)
  assert.deepEqual(second.failures, ['AC-2'])
  assert.equal(state.status().project.partStatus.P1, 'returned')
})

test('模型把理由写得一模一样也不算同样的失败 —— 只看集合', async () => {
  const { state, control } = scenario(['check-a'])

  await state.dispatchNext()
  state.verifyPart({ part: 'P1', reason: '同一条理由' })

  control.failing = new Set(['check-b'])
  await state.dispatchNext()
  const second = state.verifyPart({ part: 'P1', reason: '同一条理由' })

  assert.equal(second.blocked, undefined, '理由相同、集合不同，不该判阻塞')
})

test('重试轮的提示词同样要求接口草案与接口变化：协议不因轮次松掉', async () => {
  const { state, prompts } = scenario()

  await state.dispatchNext()
  state.verifyPart({ part: 'P1' })
  await state.dispatchNext()

  assert.match(prompts[0], /接口先讲清/)
  assert.match(prompts[1], /上一轮这里没过/)
  assert.match(prompts[1], /接口先讲清/)
  assert.match(prompts[1], /以「接口变化：」开头的条目/)
})
