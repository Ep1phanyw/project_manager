/**
 * 越界改动检查 —— 用真实的临时 git 仓库验，不用桩。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { changedSinceHead, strayChanges } from '../lib/git.js'
import { headCommit } from '../lib/host.js'
import { createProjectState } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'
import { checked } from './fixtures.js'
import { REVIEW } from './world.js'

function gitRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-git-'))
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' })

  git('init')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'test')
  writeFileSync(join(dir, 'a.js'), 'const a = 1\n')
  writeFileSync(join(dir, 'b.test.js'), 'test("b", () => {})\n')
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'src', 'x.js'), 'export const x = 1\n')
  git('add', '-A')
  git('commit', '-m', 'init')

  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('不是 git 仓库时返回 null，不报错', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-nogit-'))
  try {
    assert.equal(changedSinceHead(dir), null)
    assert.equal(strayChanges(dir, ['a.js']), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('只改了声明的文件时，没有越界', () => {
  const { dir, cleanup } = gitRepo()
  try {
    writeFileSync(join(dir, 'a.js'), 'const a = 2\n')

    assert.deepEqual(strayChanges(dir, ['a.js']), [])
  } finally {
    cleanup()
  }
})

test('改了声明之外的文件时能抓出来，并说清是改动还是删除', () => {
  const { dir, cleanup } = gitRepo()
  try {
    writeFileSync(join(dir, 'b.test.js'), 'test("b", () => {})\n// 少了一条断言\n')

    const stray = strayChanges(dir, ['a.js'])

    assert.equal(stray.length, 1)
    assert.match(stray[0], /b\.test\.js/)
    assert.match(stray[0], /改动/)
  } finally {
    cleanup()
  }
})

test('声明一个目录时，它下面的文件算覆盖到', () => {
  const { dir, cleanup } = gitRepo()
  try {
    writeFileSync(join(dir, 'src', 'x.js'), 'export const x = 2\n')

    assert.deepEqual(strayChanges(dir, ['src']), [])
  } finally {
    cleanup()
  }
})

test('写 ./a.js 与 a.js 视为同一个文件', () => {
  const { dir, cleanup } = gitRepo()
  try {
    writeFileSync(join(dir, 'a.js'), 'const a = 3\n')

    assert.deepEqual(strayChanges(dir, ['./a.js']), [])
  } finally {
    cleanup()
  }
})

test('未改动的仓库没有越界', () => {
  const { dir, cleanup } = gitRepo()
  try {
    assert.deepEqual(strayChanges(dir, ['a.js']), [])
  } finally {
    cleanup()
  }
})

test('派分前就脏了的文件不算这一部分的越界，真的越界照报', () => {
  const { dir, cleanup } = gitRepo()
  try {
    // 用户自己还没提交的改动：派分前就在那儿。
    writeFileSync(join(dir, 'b.test.js'), 'test("b", () => {})\n// 用户自己改的\n')
    const baseline = changedSinceHead(dir).map((change) => change.path)

    // 这一部分又动了别人负责的文件。
    writeFileSync(join(dir, 'src', 'x.js'), 'export const x = 2\n')

    const stray = strayChanges(dir, ['a.js'], { baseline })

    assert.equal(stray.length, 1, stray.join('、'))
    assert.match(stray[0], /src\/x\.js/)
    assert.doesNotMatch(stray.join('、'), /b\.test\.js/, '本来就脏的那个不该被指控')
  } finally {
    cleanup()
  }
})

test('派分时把越界改动记进记录', async () => {
  const store = memoryStore()
  const state = createProjectState({ runCommand: () => ({ code: 0, output: 'ok' }),
    store,
    runChild: async () => ({
      ok: true,
      report: { status: 'done', summary: '做完了', evidence: ['test：绿'], review: REVIEW },
    }),
    strayCheck: () => ['b.test.js（改动）'],
  })

  state.startProject({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) })
  state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })
  state.approvePlan({ by: 'user' })

  const result = await state.dispatchNext()

  assert.equal(result.ok, true, result.problem)
  assert.deepEqual(result.stray, ['b.test.js（改动）'])

  const latest = state.status().project.records.at(-1)
  assert.deepEqual(latest.stray, ['b.test.js（改动）'], '换个实例读回来也在')
})

test('状态机在派分前拍基线，并把它交给越界检查', async () => {
  const seen = []
  const state = createProjectState({ runCommand: () => ({ code: 0, output: 'ok' }),
    store: memoryStore(),
    runChild: async () => ({
      ok: true,
      report: { status: 'done', summary: '做完了', evidence: ['test：绿'], review: REVIEW },
    }),
    dirtyPaths: () => ['b.test.js'],
    strayCheck: (part, { baseline } = {}) => {
      seen.push({ files: part.files, baseline })
      return baseline?.includes('b.test.js') ? [] : ['b.test.js（改动）']
    },
  })

  state.startProject({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) })
  state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })
  state.approvePlan({ by: 'user' })

  const result = await state.dispatchNext()

  assert.equal(result.ok, true, result.problem)
  assert.deepEqual(seen[0].baseline, ['b.test.js'], '派分那一刻的脏文件要传下去')
  assert.deepEqual(result.stray, [], '本来就脏的不算越界')
})

test('越界检查自己抛错时不影响派分', async () => {
  const store = memoryStore()
  const state = createProjectState({ runCommand: () => ({ code: 0, output: 'ok' }),
    store,
    runChild: async () => ({
      ok: true,
      report: { status: 'done', summary: '做完了', evidence: ['test：绿'], review: REVIEW },
    }),
    strayCheck: () => {
      throw new Error('git 炸了')
    },
  })

  state.startProject({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) })
  state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })
  state.approvePlan({ by: 'user' })

  const result = await state.dispatchNext()

  assert.equal(result.ok, true)
  assert.deepEqual(result.stray, [])
})

// ── 审查的固定点：派分前的 HEAD ─────────────────────────────

test('派分前拍 HEAD：git 仓库里拿到 SHA，未提交改动不改变它', () => {
  const { dir, cleanup } = gitRepo()
  try {
    const head = headCommit(dir)

    assert.match(head, /^[0-9a-f]{40}$/i)
    writeFileSync(join(dir, 'a.js'), 'const a = 2\n')
    assert.equal(headCommit(dir), head, '固定点是 HEAD，不是工作区的内容')
  } finally {
    cleanup()
  }
})

test('不是 git 仓库、或还没有提交时，HEAD 拿不到就返回 null', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-nogit-head-'))
  try {
    assert.equal(headCommit(dir), null, '不是仓库')

    execFileSync('git', ['-C', dir, 'init'], { stdio: 'ignore' })
    assert.equal(headCommit(dir), null, '空仓库还没有 HEAD')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('派分时把真实的 HEAD 与已脏文件带进提示词', async () => {
  const { dir, cleanup } = gitRepo()
  try {
    // 用户自己先改了一个文件：它是派分前就脏的，要作为基线写进提示词。
    writeFileSync(join(dir, 'b.test.js'), 'test("b", () => {})\n// 用户自己改的\n')

    let prompt = ''
    const state = createProjectState({
      store: memoryStore(),
      runCommand: () => ({ code: 0, output: 'ok' }),
      runChild: async (task) => {
        prompt = task.prompt
        return {
          ok: true,
          report: { status: 'done', summary: '做完了', evidence: ['test：绿'], review: REVIEW },
        }
      },
      headCommit: () => headCommit(dir),
      dirtyPaths: () => changedSinceHead(dir)?.map((change) => change.path) ?? null,
    })

    state.startProject({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) })
    state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })
    state.approvePlan({ by: 'user' })

    const result = await state.dispatchNext()

    assert.equal(result.ok, true, result.problem)
    assert.match(prompt, new RegExp(headCommit(dir)))
    assert.match(prompt, /派分前已经脏了的文件：b\.test\.js/)
  } finally {
    cleanup()
  }
})
