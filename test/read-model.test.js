import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createProjectState, createReadModel } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'

/**
 * 只读模型的不变量：读一个项目**只需要 store**。
 *
 * 这条以前只是约定 —— 面板自己拼一个「只注三项」的状态机，少注的那几项不会报错，
 * 只会在某个分支里静默给出错答案。现在写路径的注入被换成会抛错的桩：
 * 谁在读的时候顺手动用了它们，测试立刻炸。
 */

function richProject() {
  const store = memoryStore()
  const state = createProjectState({
    store,
    now: () => Date.parse('2026-11-23T06:00:00.000Z'),
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => ({
      ok: true,
      report: { status: 'needs-user-verification', summary: '看眼界面', evidence: ['docs/a.png'] },
    }),
  })
  state.startProject({
    name: 'demo',
    goal: '做点事',
    acceptance: [{ text: '能看见', check: { kind: 'judgement' } }],
  })
  state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })
  state.approvePlan({ by: 'user' })
  return { store, state }
}

test('只给 store 就能读出完整状态：裁决、记录、部分、验收标准都在', async () => {
  const { store, state } = richProject()
  await state.dispatchNext({})

  const read = createReadModel({ store })
  const result = read.status('demo')

  assert.equal(result.ok, true, result.problem)
  assert.equal(result.project.slug, 'demo')
  assert.equal(result.project.decision.kind, 'confirm-part')
  assert.equal(result.project.parts.length, 1)
  assert.equal(result.project.records.length, 1)
  assert.equal(result.project.acceptance.length, 1)
  // 收尾进度也由读路径算好。
  assert.equal(result.project.acceptanceStage.state, 'none')
})

test('读不出来的项目照常给可读的错误', () => {
  const read = createReadModel({ store: memoryStore() })

  const missing = read.status('nope')
  assert.equal(missing.ok, false)
  assert.match(missing.problem, /还没有项目|找不到/)

  const huge = createReadModel({ store: memoryStore() })
  assert.equal(huge.status(undefined).ok, false, '没有任何项目时要说清楚')
})

test('读路径一旦用到写路径的注入，会当场炸而不是静默给错答案', async () => {
  const { store } = richProject()
  const read = createReadModel({ store })

  // 读状态成功就说明写路径的桩一次都没被碰到。
  assert.equal(read.status('demo').ok, true)

  // 构造参数缺 store 时直接拒绝，别造一个「看起来能用」的读模型。
  assert.throws(() => createReadModel({}), /缺少 store/)
  assert.throws(() => createReadModel({ store: {} }), /缺少 store/)
})
