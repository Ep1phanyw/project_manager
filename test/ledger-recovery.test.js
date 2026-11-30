import { test } from 'node:test'
import assert from 'node:assert/strict'

import { formatStatus } from '../lib/format.js'
import { parseRecords, renderRecords } from '../lib/records.js'
import { createProjectState } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'
import { checked } from './fixtures.js'

const AT = '2026-11-23T06:00:00.000Z'

const PLAN = [
  { title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] },
  { title: '写文档', files: ['docs/a.md'], evidence: 'artifact', covers: ['AC-1'] },
]

const DONE = { status: 'done', summary: '做完了', evidence: ['test：全绿'] }

function setup({
  store = memoryStore(),
  runChild = async () => ({ ok: true, report: DONE }),
  strayCheck = null,
} = {}) {
  const state = createProjectState({
    store,
    now: () => Date.parse(AT),
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild,
    strayCheck,
  })
  state.startProject({ name: 'demo', goal: '做点事', acceptance: checked(['能登录']) })
  state.submitPlan({ parts: PLAN })
  state.approvePlan({ by: 'user' })
  return { store, state }
}

/** 等到盘上出现（或满足）某个条件，最多等一会儿。 */
async function until(check, label) {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`等不到：${label}`)
}

// ── 在飞台账：结算写不回去 ────────────────────────────────

test('结果没能落盘时，把出口说出来，并且真的能从「在飞」里出来', async () => {
  const base = memoryStore()
  let armed = false
  let writes = 0

  // 第二次写入（= 把结果替换掉那条在飞）失败：模拟磁盘满、被锁住。
  const store = {
    ...base,
    write: (slug, documents) => {
      if (armed) {
        writes += 1
        if (writes === 2) throw new Error('磁盘满了')
      }
      return base.write(slug, documents)
    },
  }

  const { state } = setup({ store })
  armed = true

  const dispatched = await state.dispatchNext({})

  assert.equal(dispatched.ok, false)
  // 不能只说「写不了」：得告诉用户这一步现在能不能出来、怎么出来。
  assert.match(dispatched.problem, /没能落盘/)
  assert.match(dispatched.problem, /resolve/)

  // 盘上那条「在飞」还在 —— 这正是要能解除的东西（同一个进程写的，不算「中断」）。
  assert.equal(state.status().project.partStatus.P1, 'running')

  const resolved = state.resolvePart({ by: 'user', part: 'P1', reason: '写盘坏了，重来' })
  assert.equal(resolved.ok, true, resolved.problem)
  assert.equal(state.status().project.partStatus.P1, 'resolved')
})

// ── 改计划：子对话还在跑 ──────────────────────────────────

test('子对话还在跑的时候不许改计划', async () => {
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })

  const { store, state } = setup({
    runChild: async () => {
      await gate
      return { ok: true, report: DONE }
    },
  })

  const dispatched = state.dispatchNext({})
  await until(() => (store.read('demo')?.parts ?? '').includes('- 状态：running'), '在飞记录')

  const changed = state.submitPlan({ parts: PLAN })
  assert.equal(changed.ok, false)
  assert.match(changed.problem, /还在跑/)
  // 在飞记录必须还在：改计划不能把它连根删掉。
  assert.match(store.read('demo').parts, /- 状态：running/)

  release()
  await dispatched
})

// ── 存档编解码：理由 ──────────────────────────────────────
test('裁决记录的理由写下去以后读得回来', () => {
  const record = {
    partId: 'AC',
    attempt: 1,
    at: AT,
    status: 'returned',
    summary: '整体跑过了',
    evidence: ['node test/run.js 通过'],
    reason: '还差一条验收标准',
  }

  const [back] = parseRecords(renderRecords([record]))

  assert.equal(back.reason, '还差一条验收标准')
  // 磁盘格式没变：裁决记录只有 `### 理由` 一行，所以两者拿到同一段文字。
  // 旧记录里这一行本来是当时抄进去的摘要 —— 当理由显示，比空着强。
  assert.equal(back.summary, '还差一条验收标准')
})

// ── 记录要如实：没查成 ≠ 没越界 ──────────────────────────

test('越界检查查不了时，记成「没查成」而不是「没越界」', async () => {
  for (const strayCheck of [() => null, () => { throw new Error('git 不在') }]) {
    const { state } = setup({ strayCheck })

    const dispatched = await state.dispatchNext({})
    const { project } = state.status()
    const latest = project.records.at(-1)

    assert.equal(latest.strayUnchecked, true)
    assert.deepEqual(latest.stray, [])
    // 派分结果也要说：模型看到的不能只是「没越界」。
    assert.equal(dispatched.strayUnchecked, true)
    // 状态文本也要说：查不了和干净不能长得一样。
    assert.match(formatStatus(project), /没查成/)
  }
})

test('没配越界检查时不算「没查成」：那是不适用，不是查过', async () => {
  const { state } = setup()

  await state.dispatchNext({})

  assert.equal(state.status().project.records.at(-1).strayUnchecked, false)
})

// ── 检查的严格性：宽容要看得见 ────────────────────────────

test('老文件里没写输出断言：读得出来，但标成宽容，且不写回文件', () => {
  const { store, state } = setup()

  // 模拟一份旧文件：命令检查既没有输出断言，也没有声明允许空输出。
  const raw = store.read('demo').acceptance.replace('- 允许空输出：是\n', '')
  assert.doesNotMatch(raw, /允许空输出/)
  store.write('demo', { acceptance: raw })

  const { project } = state.status()

  // 仍然读得出来（不把老项目读死），但宽容是**推断**的，不是它声明的。
  assert.equal(project.acceptance[0].check.allowEmptyOutput, true)
  assert.equal(project.acceptance[0].check.inferredEmptyOutput, true)
  assert.match(formatStatus(project), /没写输出断言/)
})
