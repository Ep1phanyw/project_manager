import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createProjectState } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'
import { REPORTS } from './world.js'

/**
 * 配了整体核对命令、却拿不到执行能力时：**拒绝**收尾验收，而不是静默跳过。
 *
 * 以前是 fail-open：`if (project.verify && typeof runVerify === 'function')` ——
 * 缺执行器就走「没配核对命令」那条分支，用户以为整体检查跑过了，其实一次都没跑。
 * 同一个文件里 fileHash 缺失是 fail-closed，checks.js 缺执行器也是明确拒绝。
 */

const AT = '2026-11-23T06:00:00.000Z'
const ACCEPTANCE = [
  {
    text: '能看见',
    check: {
      kind: 'command',
      command: 'check',
      expectExit: 0,
      allowEmptyOutput: true,
      proves: '命令 check 的退出码是 0',
      notProves: '没有覆盖命令 check 之外的其它行为',
    },
  },
]

test('带 verify 的项目、宿主机没有 runVerify：acceptRun 被拒并说清原因', async () => {
  const store = memoryStore()
  const state = createProjectState({
    store,
    now: () => Date.parse(AT),
    runChild: async () => ({ ok: true, report: REPORTS.done }),
    // 逐条检查的执行器有，整体核对命令的执行器故意不给。
    runCommand: () => ({ code: 0, output: 'ok' }),
  })

  const started = state.startProject({
    name: 'demo',
    goal: '做点事',
    acceptance: ACCEPTANCE,
    // 整体核对和普通命令检查同形：命令 + 两项声明（这里只验缺执行器时的 fail-closed）。
    verify: {
      kind: 'command',
      command: 'node test/run.js',
      proves: 'node test/run.js 退出码为 0',
      notProves: '没有覆盖真实界面交互',
    },
  })
  assert.equal(started.ok, true, started.problem)
  assert.equal(state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] }).ok, true)
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)
  await state.dispatchNext({})

  const verified = state.verifyPart({ part: 'P1' })
  assert.equal(verified.ok, true, verified.problem)

  const result = state.acceptRun({ summary: '跑过了', evidence: ['test：ok'] })
  assert.equal(result.ok, false, '缺执行器时不能当作「没配核对命令」')
  assert.match(result.problem, /整体核对命令|执行能力/)
})

test('没配 verify 的项目照常记录收尾验收（不放宽别的路径）', async () => {
  const store = memoryStore()
  const state = createProjectState({
    store,
    now: () => Date.parse(AT),
    runChild: async () => ({ ok: true, report: REPORTS.done }),
    runCommand: () => ({ code: 0, output: 'ok' }),
  })

  state.startProject({ name: 'demo', goal: '做点事', acceptance: ACCEPTANCE })
  state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })
  state.approvePlan({ by: 'user' })
  await state.dispatchNext({})
  state.verifyPart({ part: 'P1' })

  const result = state.acceptRun({ summary: '跑过了', evidence: ['test：ok'] })
  assert.equal(result.ok, true, result.problem)
})
