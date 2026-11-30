import { test } from 'node:test'
import assert from 'node:assert/strict'

import { REPORTS, approved, failingStore, planned, recordingStore, twoParts, until, writeRecords, world } from './world.js'

/**
 * 测试世界自己的体检：它要是造出一个不合法的项目，所有用它的测试都会一起错。
 */

test('默认世界：批准之后可以派分，子对话回报完成', async () => {
  const { state } = approved()

  const dispatched = await state.dispatchNext({})

  assert.equal(dispatched.ok, true, dispatched.problem)
  assert.equal(dispatched.report.status, 'done')
  const { project } = state.status()
  assert.equal(project.parts.length, 1)
  assert.equal(project.records.length, 1)
})

test('planned 停在待批准；twoParts 有两个部分', () => {
  assert.equal(planned().state.status().project.decision.kind, 'approve-plan')
  assert.equal(twoParts().state.status().project.parts.length, 2)
})

test('回报可以换：pending 让部分进入「等你确认」', async () => {
  const { state } = approved({ report: REPORTS.pending })

  await state.dispatchNext({})

  assert.equal(state.status().project.decision.kind, 'confirm-part')
})

test('failingStore 按 arm 后的第 N 次写入失败', () => {
  const { store, arm } = failingStore({ failOn: 2 })
  arm()

  assert.doesNotThrow(() => store.write('demo', { project: 'a' }))
  assert.throws(() => store.write('demo', { project: 'b' }), /磁盘满了/)
  assert.doesNotThrow(() => store.write('demo', { project: 'c' }))
})

test('recordingStore 记下每次写入的文档集合', () => {
  const { store, take } = recordingStore()

  store.write('demo', { parts: 'x', plan: 'y' })

  assert.deepEqual(take(), ['parts,plan'])
  assert.deepEqual(take(), [])
})

test('writeRecords 能造出「别的进程留下的在飞」与「等确认」两种记录', async () => {
  const { store, state } = approved()

  // 实例不是本进程：读出来就是「中断」，要用户解除。
  writeRecords(store, [{ partId: 'P1', status: 'running', instance: 'pid-1' }])
  assert.equal(state.status().project.partStatus.P1, 'interrupted')

  writeRecords(store, [
    { partId: 'P1', status: 'needs-user-verification', summary: '看眼', evidence: ['docs/a.png'] },
  ])
  const { project } = state.status()
  assert.equal(project.decision.kind, 'confirm-part')
  assert.deepEqual(project.decision.evidence, ['docs/a.png'])
})

test('world 可以完全不注入，直接给一个能跑的状态机', () => {
  const { state } = world()

  assert.equal(state.status().ok, false, '还没有项目')
})

test('until 会等到条件成立，也会在等不到时抛错', async () => {
  let flag = false
  setTimeout(() => {
    flag = true
  }, 10)
  await until(() => flag, 'flag')

  await assert.rejects(until(() => false, '永远不成立'), /等不到：永远不成立/)
})
