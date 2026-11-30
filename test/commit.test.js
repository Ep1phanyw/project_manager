import { test } from 'node:test'
import assert from 'node:assert/strict'

import { DOCUMENT_ORDER, createCommit } from '../lib/commit.js'
import { memoryStore } from './memory-store.js'
import { ACCEPTANCE, ONE_PART, recordingStore, world } from './world.js'

const PLAN = ONE_PART

// ── 接缝本身 ──────────────────────────────────────────────

test('拼错 key 立刻报错，而不是静默少写一份', () => {
  const commit = createCommit({ store: memoryStore() })

  assert.throws(
    () => commit.save('demo', { part: 'x' }),
    /不认识的文档「part」/,
    '少一个 s 的笔误必须炸',
  )
  assert.throws(() => commit.save('demo', {}), /没有要写的东西/)
  assert.throws(() => commit.save('demo', null), /没有要写的东西/)
})

test('无论调用方怎么写，落盘顺序都是固定的：project.md 最后', () => {
  const seen = []
  const commit = createCommit({
    store: {
      write: (slug, documents) => {
        seen.push(Object.keys(documents).join(','))
      },
    },
  })

  commit.save('demo', { project: 'p', acceptance: 'a', parts: 'r', plan: 'l' })
  commit.save('demo', { project: 'p', plan: 'l' })

  assert.deepEqual(seen, ['parts,plan,acceptance,project', 'plan,project'])
  assert.deepEqual(DOCUMENT_ORDER, ['parts', 'plan', 'acceptanceRun', 'acceptance', 'project'])
})

test('解析后的值由接缝自己渲染：调用点不再各调 render', () => {
  const written = []
  const commit = createCommit({
    store: {
      write: (slug, documents) => {
        written.push(documents)
      },
    },
    render: {
      parts: (records) => `记录:${records.length}`,
      acceptanceRun: (records) => (records.length === 0 ? '' : `收尾:${records.length}`),
    },
  })

  commit.save('demo', { parts: [{ partId: 'P1' }], acceptanceRun: [] })

  assert.deepEqual(written, [{ parts: '记录:1', acceptanceRun: '' }])
})

test('要渲染却没有渲染器：立刻报错，不写半份', () => {
  const written = []
  const commit = createCommit({
    store: {
      write: (slug, documents) => {
        written.push(documents)
      },
    },
  })

  assert.throws(() => commit.save('demo', { project: { name: 'x' } }), /没有「project」的渲染器/)
  assert.deepEqual(written, [])
})

// ── 现状特征：每个操作写哪几份 ────────────────────────────
// 这一组是「搬结构不许改行为」的尺子：以后要挪渲染（C3b）时，先看它有没有变。

test('每个操作写哪几份文档：现状记录', async () => {
  const recorded = recordingStore()
  const { state } = world({ store: recorded.store })

  state.startProject({ name: 'demo', goal: '做点事', acceptance: ACCEPTANCE })
  assert.deepEqual(recorded.take(), ['acceptance,project'])

  state.submitPlan({ parts: PLAN })
  assert.deepEqual(recorded.take(), ['parts,plan,acceptanceRun,project'])

  state.approvePlan({ by: 'user' })
  assert.deepEqual(recorded.take(), ['project'])

  // 派分：先写在飞，再结算 —— 两次都只碰 parts.md。
  await state.dispatchNext({})
  assert.deepEqual(recorded.take(), ['parts', 'parts'])

  state.verifyPart({ part: 'P1' })
  assert.deepEqual(recorded.take(), ['parts'])

  state.acceptRun({ summary: '跑过了', evidence: ['ok'] })
  assert.deepEqual(recorded.take(), ['acceptanceRun'])

  state.declineAcceptance({ by: 'user', reason: '再改' })
  assert.deepEqual(recorded.take(), ['acceptanceRun'])

  state.reopenCriteria({ by: 'user' })
  assert.deepEqual(recorded.take(), ['project'])

  state.abandonProject({ by: 'user', reason: '不做了' })
  assert.deepEqual(recorded.take(), ['project'])
})
