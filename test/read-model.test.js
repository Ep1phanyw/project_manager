import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createReader } from '../lib/read-state.js'
import { memoryStore } from './memory-store.js'
import { REPORTS, approved } from './world.js'

/**
 * 只读路径的不变量：读一个项目**只需要 store**。
 *
 * 它由 lib/read-state.js 的 createReader 装配，只拿 store 与三个配置项；
 * 写路径的注入（runChild / runCommand / fileHash / snapshot …）在这一层根本拿不到。
 */

test('只给 store 就能读出完整状态：裁决、记录、部分、验收标准都在', async () => {
  const { store, state } = approved({ report: REPORTS.pending })
  await state.dispatchNext({})

  const result = createReader({ store }).load({ project: 'demo' }, { allowAbandoned: true })

  assert.equal(result.ok, true, result.problem)
  assert.equal(result.project.slug, 'demo')
  assert.equal(result.project.decision.kind, 'confirm-part')
  assert.equal(result.project.parts.length, 1)
  assert.equal(result.project.records.length, 1)
  assert.equal(result.project.acceptance.length, 1)
  assert.equal(result.project.acceptanceStage.state, 'none')
})

test('读不出来的项目照常给可读的错误', () => {
  const reader = createReader({ store: memoryStore() })

  const missing = reader.load({ project: 'nope' }, { allowAbandoned: true })
  assert.equal(missing.ok, false)
  assert.match(missing.problem, /还没有项目|找不到/)

  assert.equal(reader.load({}, { allowAbandoned: true }).ok, false, '没有任何项目时要说清楚')
})

test('读模型只认 store：别的服务一个都不用给，缺 store 直接拒绝', () => {
  const { store } = approved({ report: REPORTS.pending })

  // 只有 read / listProjects 的 store 也能读 —— 这就是「只需要 store」的证明。
  const bare = {
    read: store.read,
    listProjects: store.listProjects,
  }
  assert.equal(createReader({ store: bare }).load({ project: 'demo' }, { allowAbandoned: true }).ok, true)

  assert.throws(() => createReader({}), /缺少 store/)
  assert.throws(() => createReader({ store: {} }), /缺少 store/)
})
