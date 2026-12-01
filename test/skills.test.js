import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  FLOW,
  bundledRoot,
  byLastModified,
  continueBrief,
  flowBrief,
  flowSkillRegistrations,
  mapPicker,
  missingSkills,
  readSkill,
  skillRegistrations,
  standaloneSkillRegistrations,
} from '../lib/skills.js'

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

test('包里自带的两个独立技能都能读到正文：架构扫描要自带附件要点与深度模块词汇', () => {
  const improve = readSkill('improve-codebase-architecture', bundledRoot(), null)
  const review = readSkill('code-review', bundledRoot(), null)

  assert.ok(improve && improve.length > 2000, 'improve-codebase-architecture 应该有正文')
  assert.ok(review && review.length > 1000, 'code-review 应该有正文')

  // 架构扫描：写临时目录的 HTML 报告（Tailwind + Mermaid）、before/after、让用户挑一个。
  assert.match(improve, /architecture-review-<timestamp>\.html/)
  assert.match(improve, /cdn\.tailwindcss\.com/)
  assert.match(improve, /Mermaid/)
  assert.match(improve, /before\/after/i)
  assert.match(improve, /Which of these would you like to explore/)

  // 附件是技能正文里指不到的链接：HTML 脚手架与画图要点必须已经内联。
  assert.doesNotMatch(improve, /HTML-REPORT\.md/)
  assert.match(improve, /mermaid\.initialize/)
  assert.match(improve, /Cross-section|Mass diagram|Call-graph collapse/)

  // 深度模块词汇与 deletion test 内联（本机没装 codebase-design 时也能用）。
  for (const term of ['module', 'interface', 'depth', 'seam', 'adapter', 'leverage', 'locality']) {
    assert.match(improve, new RegExp(`\\*\\*${term}\\*\\*`, 'i'), `词汇表里要有 ${term}`)
  }
  assert.match(improve, /deletion test/i)
  assert.match(improve, /codebase-design/)

  // 依赖的 grilling / domain-modeling 缺装时就地内联做同样的事，流程不断。
  assert.match(improve, /not installed/)

  // 两轴审查：两个并行子代理照旧，spec 来源换成本仓库 .scratch/ 的约定。
  assert.match(review, /parallel sub-agents/)
  assert.match(review, /## Standards/)
  assert.match(review, /## Spec/)
  assert.match(review, /\.scratch\/<feature>\/spec\.md/)
  assert.match(review, /docs\/agents\/issue-tracker\.md/)
  assert.doesNotMatch(review, /setup-matt-pocock-skills/)
})

test('独立技能也注册原名 + 别名，只给用户，且不进流程引导', () => {
  const registrations = standaloneSkillRegistrations(bundledRoot(), null)

  assert.deepEqual(
    registrations.map((item) => item.name),
    [
      'improve-codebase-architecture',
      'project-manager-architecture',
      'code-review',
      'project-manager-review',
    ],
  )
  for (const item of registrations) {
    assert.equal(item.invocation.modelInvocable, false, '独立技能只给用户，模型手里有内联要点')
    assert.equal(item.invocation.userInvocable, true)
    assert.equal(item.source, 'bundled', 'source 缺了会让加载时报错')
    // 独立技能是整份正文，不加「第 N 步」的流程包装。
    assert.doesNotMatch(item.content, /第 \d 步/)
  }

  // 它们不进 FLOW、不出现在 /manager 的流程指令里。
  assert.deepEqual(
    FLOW.map((skill) => skill.name),
    ['wayfinder', 'to-spec', 'to-tickets'],
  )
  const brief = flowBrief(bundledRoot(), null)
  for (const skill of registrations) {
    assert.ok(!brief.includes(skill.name), `流程指令里不该出现 ${skill.name}`)
  }

  // 全部注册条目 = 三个流程技能 × 2 + 两个独立技能 × 2。
  const all = skillRegistrations(bundledRoot(), null)
  assert.equal(all.length, 10)
  assert.deepEqual(
    all.slice(0, 6).map((item) => item.name),
    flowSkillRegistrations(bundledRoot(), null).map((item) => item.name),
  )
})

test('独立技能也走本地优先、包里兜底', () => {
  const { root: bundled, cleanup: cleanupBundled } = fakeRoot(['improve-codebase-architecture'])
  const { root: local, cleanup: cleanupLocal } = fakeRoot([])
  try {
    let found = standaloneSkillRegistrations(bundled, local)
    assert.deepEqual(
      found.map((item) => item.name),
      ['improve-codebase-architecture', 'project-manager-architecture'],
    )
    assert.match(found[0].content, /正文 improve-codebase-architecture/)
    assert.equal(found[0].source, 'bundled')

    writeFileSync(join(local, 'improve-codebase-architecture.md'), '# 本地\n\n本地的架构扫描。\n')
    found = standaloneSkillRegistrations(bundled, local)
    assert.match(found[0].content, /本地的架构扫描/)
    assert.equal(found[0].source, 'local')
  } finally {
    cleanupBundled()
    cleanupLocal()
  }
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

test('只有一张地图时换成「接着解」短引导：地图路径 + Work through the map，不打三步', () => {
  const brief = continueBrief({ name: 'flow-skills', path: '.scratch/flow-skills/map.md' })

  // 三句话：地图在哪、用哪种模式接着解、解完交给谁。
  assert.match(brief, /\.scratch\/flow-skills\/map\.md/)
  assert.match(brief, /\.scratch\/flow-skills\/decisions\//)
  assert.match(brief, /Work through the map/)
  assert.match(brief, /manager_flow_skill/)
  assert.match(brief, /project-manager-wayfinder/)
  assert.match(brief, /to-spec/)
  assert.match(brief, /to-tickets/)

  // 不打三步流程（不跟 flowBrief 抢），也不报还剩几张 —— 进度由 wayfinder 自己判断。
  assert.doesNotMatch(brief, /1\. 用 manager_flow_skill/)
  assert.doesNotMatch(brief, /还剩|剩余|还有 \d+ 张/)
  // 也不把自己说成「先读懂现状」：那是没有地图、要重新访谈时才需要的。
  assert.doesNotMatch(brief, /先读懂它现在是什么|不是空的/)
  assert.ok(brief.split('\n').length < 10, '短引导应该短')
})

test('多张地图按最后改动时间倒序列出：项目名、路径、时间都在，并提示用 /manager <项目名> 指定', () => {
  const brief = mapPicker([
    { name: 'older', path: '.scratch/older/map.md', modifiedAt: '2026-11-20T03:00:00.000Z' },
    { name: 'newest', path: '.scratch/newest/map.md', modifiedAt: '2026-12-01T02:00:00.000Z' },
    { name: 'middle', path: '.scratch/middle/map.md', modifiedAt: '2026-11-25T09:30:00.000Z' },
  ])

  const newest = brief.indexOf('newest')
  const middle = brief.indexOf('middle')
  const older = brief.indexOf('older')
  assert.ok(newest > 0, '最近的排在前面')
  assert.ok(middle > newest, '第二新的排在第二行')
  assert.ok(older > middle, '最旧的排在最后')

  // 每行三样东西：项目名（目录名）、地图路径、最后改动时间。
  assert.match(brief, /newest —— \.scratch\/newest\/map\.md（最后改动 2026-12-01T02:00:00\.000Z）/)
  assert.match(brief, /3 张/)
  assert.match(brief, /\/manager <项目名>/)

  // 插件不替用户挑：没有推荐、没有「先解这张」。
  assert.doesNotMatch(brief, /推荐|先解这张/)
  // 也不读工单、不报进度。
  assert.doesNotMatch(brief, /decisions\/NN|Status: open|还剩|剩余/)
})

test('同一时间改动的两张地图按名字排，排序稳定且不改原数组', () => {
  const maps = [
    { name: 'b', modifiedAt: '2026-12-01T00:00:00.000Z' },
    { name: 'a', modifiedAt: '2026-12-01T00:00:00.000Z' },
  ]
  const sorted = [...maps].sort(byLastModified)

  assert.deepEqual(
    sorted.map((map) => map.name),
    ['a', 'b'],
  )
  assert.deepEqual(
    maps.map((map) => map.name),
    ['b', 'a'],
    '排序不该改传进来的数组',
  )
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
