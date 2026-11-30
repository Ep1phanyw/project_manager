import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DEFAULT_PARALLEL_LIMIT,
  HARD_PARALLEL_LIMIT,
  readParallelLimit,
  readPreRun,
  readSnapshotMode,
} from '../lib/config.js'
import { flowSkillRegistrations } from '../lib/skills.js'

// ── 配置：写错不等于写反 ──────────────────────────────────

test('配置里留空不算「写了」：环境变量照常兜底', () => {
  assert.equal(readSnapshotMode({ snapshot: '' }, { DSH_MANAGER_SNAPSHOT: 'off' }), 'off')
  assert.equal(readParallelLimit({ parallel: '' }, { DSH_MANAGER_PARALLEL: '5' }), 5)
  assert.equal(readPreRun({ preRun: '' }, { DSH_MANAGER_PRERUN: 'off' }), false)
})

test('预跑开关认得布尔 false 与常见关法', () => {
  assert.equal(readPreRun({ preRun: false }, {}), false)
  assert.equal(readPreRun({ preRun: 'NO' }, {}), false)
  assert.equal(readPreRun({ preRun: 0 }, {}), false)
  assert.equal(readPreRun({}, {}), true)
  assert.equal(readPreRun({ preRun: true }, {}), true)
})

test('并行上限只认完整整数：写错的退回默认，不猜一个数', () => {
  assert.equal(readParallelLimit({ parallel: '3abc' }, {}), DEFAULT_PARALLEL_LIMIT)
  assert.equal(readParallelLimit({ parallel: '2.9' }, {}), DEFAULT_PARALLEL_LIMIT)
  assert.equal(readParallelLimit({ parallel: '0' }, {}), DEFAULT_PARALLEL_LIMIT)
  assert.equal(readParallelLimit({ parallel: '-2' }, {}), DEFAULT_PARALLEL_LIMIT)
  assert.equal(readParallelLimit({ parallel: '99' }, {}), HARD_PARALLEL_LIMIT)
  assert.equal(readParallelLimit({ parallel: '4' }, {}), 4)
})

// ── 技能正文：空文件不算装了 ──────────────────────────────

function tempRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'pm-skills-'))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('本地技能文件是空的：退回包里那份，而不是拿一份空正文去注册', () => {
  const bundled = tempRoot()
  const local = tempRoot()
  try {
    writeFileSync(join(bundled.dir, 'to-spec.md'), '---\nname: to-spec\n---\n\n# 包里的正文\n', 'utf8')
    writeFileSync(join(local.dir, 'to-spec.md'), '   \n\n', 'utf8')

    const registrations = flowSkillRegistrations(bundled.dir, local.dir)
    const toSpec = registrations.find((item) => item.name === 'to-spec')

    assert.ok(toSpec, '应该注册 to-spec')
    assert.match(toSpec.content, /包里的正文/)
    assert.equal(toSpec.source, 'bundled', '正文来自包里，source 要如实')
  } finally {
    bundled.cleanup()
    local.cleanup()
  }
})

test('本地技能有正文时优先用本地，source 标成 local', () => {
  const bundled = tempRoot()
  const local = tempRoot()
  try {
    writeFileSync(join(bundled.dir, 'to-spec.md'), '# 包里的正文\n', 'utf8')
    writeFileSync(join(local.dir, 'to-spec.md'), '# 本地的正文\n', 'utf8')

    const toSpec = flowSkillRegistrations(bundled.dir, local.dir).find(
      (item) => item.name === 'to-spec',
    )

    assert.match(toSpec.content, /本地的正文/)
    assert.equal(toSpec.source, 'local')
  } finally {
    bundled.cleanup()
    local.cleanup()
  }
})

test('BOM 开头的技能文件也算有 frontmatter', () => {
  const root = tempRoot()
  try {
    writeFileSync(
      join(root.dir, 'to-spec.md'),
      '\uFEFF---\nname: to-spec\n---\n\n# 正文\n',
      'utf8',
    )
    const toSpec = flowSkillRegistrations(root.dir, null).find((item) => item.name === 'to-spec')
    assert.match(toSpec.content, /# 正文/)
    assert.doesNotMatch(toSpec.content, /name: to-spec/)
  } finally {
    root.cleanup()
  }
})

test('正文以水平线开头时不会被当成 frontmatter 吃掉', () => {
  const root = tempRoot()
  try {
    // 第一行是 ---，但第二行不是 key: value —— 那是正文，不是 frontmatter。
    writeFileSync(
      join(root.dir, 'to-spec.md'),
      '---\n\n# 正文\n\n---\n\n尾巴\n',
      'utf8',
    )
    const toSpec = flowSkillRegistrations(root.dir, null).find((item) => item.name === 'to-spec')
    assert.match(toSpec.content, /# 正文/)
    assert.match(toSpec.content, /尾巴/)
  } finally {
    root.cleanup()
  }
})
