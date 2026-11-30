import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createReadModel } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'
import { REPORTS, approved } from './world.js'

/**
 * 只读模型的不变量：读一个项目**只需要 store**。
 *
 * 这条以前只是约定 —— 面板自己拼一个「只注三项」的状态机，少注的那几项不会报错，
 * 只会在某个分支里静默给出错答案。现在写路径的注入被换成会抛错的桩：
 * 谁在读的时候顺手动用了它们，测试立刻炸。
 */

test('只给 store 就能读出完整状态：裁决、记录、部分、验收标准都在', async () => {
  const { store, state } = approved({ report: REPORTS.pending })
  await state.dispatchNext({})

  const result = createReadModel({ store }).status('demo')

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

  assert.equal(read.status(undefined).ok, false, '没有任何项目时要说清楚')
})

test('读路径一旦用到写路径的注入，会当场炸而不是静默给错答案', async () => {
  const { store } = approved({ report: REPORTS.pending })

  // 读状态成功就说明写路径的桩一次都没被碰到。
  assert.equal(createReadModel({ store }).status('demo').ok, true)

  // 构造参数缺 store 时直接拒绝，别造一个「看起来能用」的读模型。
  assert.throws(() => createReadModel({}), /缺少 store/)
  assert.throws(() => createReadModel({ store: {} }), /缺少 store/)
})
