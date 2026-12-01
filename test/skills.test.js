import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { bundledRoot, flowBrief, flowSkillRegistrations, missingSkills, readSkill } from '../lib/skills.js'

function fakeRoot(present = ['wayfinder', 'to-spec']) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-skills-'))
  for (const name of present) {
    writeFileSync(join(root, `${name}.md`), `# ${name}\n\n正文 ${name}。\n`)
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('包里自带的三个流程技能都能读到正文', () => {
  for (const name of ['wayfinder', 'to-spec', 'to-tickets']) {
    const body = readSkill(name, bundledRoot(), null)
    assert.ok(body && body.length > 50, `${name} 应该有正文`)
  }
})

test('旧的 grill-with-docs 已退役：正文与注册都不在', () => {
  assert.equal(readSkill('grill-with-docs', bundledRoot(), null), null)
  assert.equal(readSkill('project-manager-grill', bundledRoot(), null), null)

  const names = flowSkillRegistrations(bundledRoot(), null).map((item) => item.name)
  assert.ok(!names.includes('grill-with-docs'))
  assert.ok(!names.includes('project-manager-grill'))
})

test('wayfinder 正文带上了地图、决定工单、六段骨架与交棒约定', () => {
  const body = readSkill('wayfinder', bundledRoot(), null)

  // 目录约定：地图 + 决定工单 + 三行状态。
  assert.match(body, /\.scratch\/<effort>\/map\.md/)
  assert.match(body, /decisions\/NN-<slug>\.md/)
  assert.match(body, /Blocked by:/)
  assert.match(body, /Status: open/)
  assert.match(body, /Type:/)

  // 上游六段骨架保留。
  assert.match(body, /Plan, don't do/)
  assert.match(body, /Refer by name/)
  assert.match(body, /Ticket Types/)
  assert.match(body, /Fog of war/)
  assert.match(body, /Out of scope/)
  assert.match(body, /Decisions so far/)
  assert.match(body, /Not yet specified/)

  // 研究工单只写 ## Answer、不碰分支；一个会话最多解一张。
  assert.match(body, /## Answer/)
  assert.match(body, /research\/<name>/)
  assert.match(body, /never resolve more than one ticket per session/)

  // 终点写死为「够 to-spec 写的 spec」，做完停下交棒。
  assert.match(body, /to-spec/)
  assert.match(body, /enough decisions accumulated that to-spec can write the spec/)
  assert.match(body, /stop and hand off to to-spec/i)

  // 提问钩子（完整协议由后续工单补全，这里至少有 ask_user_question）。
  assert.match(body, /ask_user_question/)

  // 技能缺装时的内联兜底。
  assert.match(body, /not installed/)
})

test('每个技能注册两份：原名 + 前缀别名，都只给用户调用', () => {
  const registrations = flowSkillRegistrations(bundledRoot(), null)

  assert.deepEqual(
    registrations.map((item) => item.name),
    [
      'wayfinder',
      'project-manager-wayfinder',
      'to-spec',
      'project-manager-spec',
      'to-tickets',
      'project-manager-tickets',
    ],
  )
  for (const item of registrations) {
    assert.equal(item.invocation.modelInvocable, false, '流程技能只给用户，模型走 manager_flow_skill')
    assert.equal(item.invocation.userInvocable, true)
    assert.equal(item.source, 'bundled', 'source 缺了会让加载时报错')
    assert.match(item.content, /第 \d 步/)
  }
})

test('frontmatter 被剥掉', () => {
  const { root, cleanup } = fakeRoot()
  try {
    writeFileSync(
      join(root, 'to-spec.md'),
      '---\nname: to-spec\ndescription: x\n---\n\n# To Spec\n\n正文。\n',
    )
    const body = readSkill('to-spec', root, null)
    assert.match(body, /# To Spec/)
    assert.doesNotMatch(body, /description: x/)
  } finally {
    cleanup()
  }
})

test('缺哪些技能能报出来', () => {
  const { root, cleanup } = fakeRoot(['wayfinder'])
  try {
    assert.deepEqual(missingSkills(root, null), ['to-spec', 'to-tickets'])
  } finally {
    cleanup()
  }
})

test('流程指令是短的：第一步指到 wayfinder，正文走 manager_flow_skill', () => {
  const { root, cleanup } = fakeRoot(['wayfinder', 'to-spec', 'to-tickets'])
  try {
    const brief = flowBrief(root, null)

    assert.match(brief, /wayfinder/)
    assert.match(brief, /to-spec/)
    assert.match(brief, /to-tickets/)
    assert.match(brief, /manager_flow_skill/)
    assert.match(brief, /manager_plan/)
    assert.match(brief, /来源：/)
    assert.match(brief, /project-manager-wayfinder/)
    assert.match(brief, /1\. 用 manager_flow_skill 取 wayfinder 的正文/)
    assert.doesNotMatch(brief, /grill-with-docs|project-manager-grill/)
    assert.ok(brief.split('\n').length < 20, '指令应该短')
    assert.doesNotMatch(brief, /正文 wayfinder/)
  } finally {
    cleanup()
  }
})

test('缺技能时指令里如实点名', () => {
  const { root, cleanup } = fakeRoot([])
  try {
    const brief = flowBrief(root, null)

    assert.match(brief, /缺少 wayfinder、to-spec、to-tickets/)
    assert.match(brief, /manager_start/)
  } finally {
    cleanup()
  }
})

test('本地有就用本地的，本地没有就用包里的', () => {
  const bundled = mkdtempSync(join(tmpdir(), 'dsh-bundled-'))
  const local = mkdtempSync(join(tmpdir(), 'dsh-local-'))
  try {
    writeFileSync(join(bundled, 'to-spec.md'), '# 包内\n\n包里的正文。\n')

    // 本地没有 → 用包里的
    assert.match(readSkill('to-spec', bundled, local), /包里的正文/)

    // 本地有了 → 用本地的
    writeFileSync(join(local, 'to-spec.md'), '# 本地\n\n本地的正文。\n')
    assert.match(readSkill('to-spec', bundled, local), /本地的正文/)
  } finally {
    rmSync(bundled, { recursive: true, force: true })
    rmSync(local, { recursive: true, force: true })
  }
})
