import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createReadModel } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'
import { REPORTS, approved } from './world.js'

/**
 * 只读模型的不变量：读一个项目**只需要 store**。
 *
 * 这条以前只是约定（面板自己拼一个「只注三项」的状态机，少注的那几项不会报错，
 * 只会在某个分支里静默给出错答案）。现在读路径根本不经过状态机 ——
 * 它由 lib/read-state.js 的 createReader 装配，只拿 store 与三个配置项。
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

test('读模型只认 store：别的服务一个都不用给，缺 store 直接拒绝', () => {
  const { store } = approved({ report: REPORTS.pending })

  // 只有 read / listProjects 的 store 也能读 —— 这就是「只需要 store」的证明。
  const bare = {
    read: store.read,
    listProjects: store.listProjects,
  }
  assert.equal(createReadModel({ store: bare }).status('demo').ok, true)

  assert.throws(() => createReadModel({}), /缺少 store/)
  assert.throws(() => createReadModel({ store: {} }), /缺少 store/)
})
