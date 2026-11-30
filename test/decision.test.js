import { test } from 'node:test'
import assert from 'node:assert/strict'

import { acceptanceStage, openDecision } from '../lib/decision.js'
import { formatStatus } from '../lib/format.js'
import { projectDetail } from '../lib/panel-data.js'
import { createProjectState } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'
import { checked } from './fixtures.js'

const AT = '2026-11-23T06:00:00.000Z'

function machine({ report = null, failing = [], processId = undefined } = {}) {
  const store = memoryStore()
  const state = createProjectState({
    store,
    now: () => Date.parse(AT),
    processId,
    runCommand: (command) => ({ code: failing.includes(command) ? 1 : 0, output: command }),
    runChild: async () => ({ ok: true, report }),
  })
  state.startProject({ name: 'demo', goal: '把登录流程做出来', acceptance: checked(['能登录']) })
  return { store, state }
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

/** 手写一份 parts.md：模拟另一个进程留下的记录，或记录已经自相矛盾。 */
function writeRecords(store, entries) {
  const lines = ['# 部分记录', '']
  for (const entry of entries) {
    lines.push(`## [${entry.partId}] 第 ${entry.attempt ?? 1} 次 · ${AT}`, '')
    lines.push(`- 状态：${entry.status}`)
    if (entry.instance) lines.push(`- 实例：${entry.instance}`)
    lines.push('')
    if (entry.summary) {
      lines.push('### 摘要', '', `  ${entry.summary}`, '')
    }
  }
  store.write('demo', { parts: lines.join('\n') })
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
    report: { status: 'done', summary: '做完了', evidence: ['test：全绿'] },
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

// ── 状态坏了不猜 ──────────────────────────────────────────

test('多个部分同时待确认时不选一个，而是照实说记录坏了', () => {
  const { store, state } = twoParts()

  writeRecords(store, [
    { partId: 'P1', status: 'needs-user-verification', summary: '看眼 P1' },
    { partId: 'P2', status: 'needs-user-verification', summary: '看眼 P2' },
  ])
  const { project } = state.status()

  assert.equal(project.decision.kind, null)
  assert.match(project.decision.problem, /多个部分在等确认/)
  assert.match(project.decision.problem, /P1、P2/)
  assert.match(project.decision.problem, /parts\.md/)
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
    report: { status: 'done', summary: '做完了', evidence: ['test：全绿'] },
  })

  assert.deepEqual(state.status().project.acceptanceStage, { state: 'none' })

  await state.dispatchNext({})
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  assert.deepEqual(state.status().project.acceptanceStage, { state: 'needs-run' })

  state.acceptRun({ summary: '整体跑过了', evidence: ['node test/run.js 通过'] })
  assert.equal(state.status().project.acceptanceStage.state, 'pending-confirmation')

  state.declineAcceptance({ by: 'user', reason: '还差一条' })
  assert.deepEqual(state.status().project.acceptanceStage, {
    state: 'returned',
    reason: '还差一条',
  })

  state.acceptRun({ summary: '重跑过了', evidence: ['node test/run.js 通过'] })
  state.acceptProject({ by: 'user' })
  const done = state.status().project.acceptanceStage
  assert.equal(done.state, 'done')
  // 摘要要是被确认的那次运行，不是「用户确认」这条裁决的理由。
  assert.equal(done.summary, '重跑过了')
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
