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
  flowSkillRegistrations,
  newProjectBrief,
  readSkill,
  skillRegistrations,
  standaloneSkillRegistrations,
} from '../lib/skills.js'
import { registerTools } from '../lib/tool-defs.js'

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

test('三份流程技能正文都写明了提问协议：一轮成批问、推荐在前、允许自定义、没工具就列编号清单', () => {
  for (const name of ['wayfinder', 'to-spec', 'to-tickets']) {
    const body = readSkill(name, bundledRoot(), null)

    // 协议是一节写清楚的规矩，不是散落的一句提醒。
    assert.match(body, /## Asking the user/, `${name} 要有一节提问协议`)
    assert.match(body, /ask_user_question/, `${name} 要点名提问工具`)

    // 轮次模板：一次调用带 3–6 题；2–4 个选项 + 自定义；推荐项排第一并标「推荐」。
    assert.match(body, /3–6/, `${name} 要写清一轮几题`)
    assert.match(body, /recommended option goes first/, `${name} 要写推荐在前`)
    assert.match(body, /"推荐"/, `${name} 要写推荐项怎么标`)
    assert.match(body, /custom answer/, `${name} 要允许自定义答案`)
    assert.match(body, /Multi-select/, `${name} 要写清什么时候开多选`)

    // 没有提问工具时的兜底：先说明没有选择框，再列编号清单；不报阻塞、不静默跳过。
    assert.match(body, /这个环境没有选择框/, `${name} 要写清楚没工具时怎么说`)
    assert.match(body, /numbered list/, `${name} 要写清兜底是编号清单`)
    assert.match(body, /Do not report blocked/, `${name} 不许把「没有选择框」当阻塞`)

    // 子对话不直接问用户，面板按钮算选项框。
    assert.match(body, /Child conversations never ask the user/, `${name} 要写子对话怎么走`)
    assert.match(body, /panel/, `${name} 要把面板按钮算作选项框`)
  }
})

test('提问协议按每步的场景落地：wayfinder 的开放题、to-spec 的 seam、to-tickets 的拆单', () => {
  const wayfinder = readSkill('wayfinder', bundledRoot(), null)
  // 开放题判据：能列出两个以上方向就做候选 + 推荐 + 自定义；列不出就自由输入。
  assert.match(wayfinder, /Open design questions/)
  assert.match(wayfinder, /two or more plausible directions/)
  assert.match(wayfinder, /free-form/)
  // 验收标准两段问法：先问「哪些算做完」，再逐条问「怎么核对」；判断型直接写在选项里。
  assert.match(wayfinder, /Acceptance criteria are a question round/)
  assert.match(wayfinder, /count as done/)
  assert.match(wayfinder, /only the user can judge it by eye/)
  // 阻塞材料也走提问框（解除后重派 / 改标准 / 换方案 / 自定义）。
  assert.match(wayfinder, /unblock and re-dispatch/)
  assert.match(wayfinder, /change the acceptance criterion/)
  assert.match(wayfinder, /switch approach/)

  const toSpec = readSkill('to-spec', bundledRoot(), null)
  // to-spec 不访谈，只确认测试 seam —— 上游「Do NOT interview」这句还在。
  assert.match(toSpec, /Do NOT interview the user/)
  assert.match(toSpec, /seam/)
  assert.match(toSpec, /one `ask_user_question` call/)

  const toTickets = readSkill('to-tickets', bundledRoot(), null)
  // 拆单确认：粒度、阻塞边、合并或再拆，各带推荐与自定义。
  assert.match(toTickets, /Quiz the user/)
  assert.match(toTickets, /granularity/)
  assert.match(toTickets, /blocking edges/)
  assert.match(toTickets, /merge or split/i)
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
  const brief = newProjectBrief()
  for (const skill of registrations) {
    assert.ok(!brief.includes(skill.name), `新建项目引导里不该出现 ${skill.name}`)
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

test('新建项目引导：先看现状，再按雾的大小选 wayfinder 或直接问需求，最后 manager_start + manager_plan', () => {
  const brief = newProjectBrief({
    projects: ['demo'],
    maps: [{ name: 'demo-map', path: '.scratch/demo-map/map.md' }],
    survey: { hasWork: true, top: ['README.md', 'lib'] },
  })

  // 先看工作区现状：约定文件、git、已有项目与地图、顶层条目。
  assert.match(brief, /README/)
  assert.match(brief, /AGENTS\.md/)
  assert.match(brief, /GLOSSARY\.md/)
  assert.match(brief, /docs\/adr/)
  assert.match(brief, /git/)
  assert.match(brief, /现状摘要/)
  assert.match(brief, /已经有 1 个项目：demo/)
  assert.match(brief, /demo-map/)
  assert.match(brief, /README\.md、lib/)

  // 工作区已有项目：先读项目文档，不要为了新建项目通读仓库代码。
  assert.match(brief, /先读项目文档，不要通读代码/)
  assert.match(brief, /\.scratch\/<项目名>\//)
  for (const doc of ['map.md', 'spec.md', 'plan.md', 'project.md', 'acceptance.md']) {
    assert.match(brief, new RegExp(doc.replace('.', '\\.')))
  }
  assert.match(brief, /不要为了新建项目去读整个仓库的代码/)
  assert.ok(brief.indexOf('先读项目文档') < brief.indexOf('再读 README'), '项目文档要排在 README 前面读')

  // 两条路：大而模糊走 wayfinder（正文走 manager_flow_skill），小而清楚直接问需求。
  assert.match(brief, /wayfinder/)
  assert.match(brief, /manager_flow_skill/)
  assert.match(brief, /project-manager-wayfinder/)
  assert.match(brief, /to-spec/)
  assert.match(brief, /to-tickets/)
  assert.match(brief, /大而模糊/)
  assert.match(brief, /小而清楚/)
  assert.match(brief, /直接.*问目标与验收标准/)

  // 提问协议：成批问、推荐在前、没选择框就列编号清单；先问「哪些算做完」再逐条问「怎么核对」。
  assert.match(brief, /ask_user_question/)
  assert.match(brief, /3–6/)
  assert.match(brief, /推荐/)
  assert.match(brief, /这个环境没有选择框/)
  assert.match(brief, /编号清单/)
  assert.match(brief, /哪些算做完/)
  assert.match(brief, /怎么核对/)

  // 每步停下，最后立项与交计划。
  assert.match(brief, /停下来等用户/)
  assert.match(brief, /manager_start/)
  assert.match(brief, /manager_plan/)
  assert.match(brief, /来源：/)

  // 它只是唤醒：不写需要用户再回答的问题。
  assert.doesNotMatch(brief, /？/)
})

test('新建项目引导不拦已有项目与地图：只提一句，不读工单、不报进度', () => {
  const brief = newProjectBrief({ projects: ['one', 'two'], maps: [{ name: 'm' }] })

  assert.match(brief, /已经有 2 个项目：one、two/)
  assert.match(brief, /不拦这次新建/)
  assert.match(brief, /\/manager <项目名>/)
  assert.match(brief, /\/manager status/)
  assert.doesNotMatch(brief, /Status: open|decisions\/NN|还剩|剩余/)

  // 空工作区：说「还没有项目」，不列已有项目清单。
  const empty = newProjectBrief()
  assert.match(empty, /还没有项目/)
  assert.doesNotMatch(empty, /已经有 \d+ 个项目/)
  assert.doesNotMatch(empty, /画了一半的地图/)
  assert.doesNotMatch(empty, /先读项目文档/)
  assert.match(empty, /只读需要的文件，不要通读整个仓库的代码/)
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

  // 不打新建项目引导（不跟 newProjectBrief 抢），也不报还剩几张 —— 进度由 wayfinder 自己判断。
  assert.doesNotMatch(brief, /1\. 先把工作区现状看清楚/)
  assert.doesNotMatch(brief, /还剩|剩余|还有 \d+ 张/)
  // 也不把自己说成「先读懂现状」：那是没有地图、要重新访谈时才需要的。
  assert.doesNotMatch(brief, /先读懂它现在是什么|不是空的/)
  assert.ok(brief.split('\n').length < 10, '短引导应该短')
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

test('manager_start 的描述要求先问后用：目标与验收标准都用提问框问出来', () => {
  const list = []
  registerTools({
    ctx: { effect: (fn) => fn(), tools: { register: (definition) => list.push(definition) } },
    stateFor: () => ({}),
    deps: {
      commandName: 'manager',
      evidenceTypes: ['test'],
      arming: { isArmed: () => true },
      listProjects: async () => [],
    },
  })

  const start = list.find((item) => item.name === 'manager_start')
  const block = list.find((item) => item.name === 'manager_block')

  // 先问「哪些算做完」，再逐条问「怎么核对」，判断型标准直接在选项里表达。
  assert.match(start.description, /ask_user_question/)
  assert.match(start.description, /哪些算做完/)
  assert.match(start.description, /怎么核对/)
  assert.match(start.description, /判断型/)
  // 只加在 start 上：别的工具描述不扯提问协议，免得噪音。
  assert.doesNotMatch(block.description, /ask_user_question/)
})

test('新建项目引导教检查声明怎么起草：实际观察到的事实 + 不能覆盖的范围，先给用户看', () => {
  const brief = newProjectBrief()

  assert.match(brief, /proves/)
  assert.match(brief, /notProves/)
  assert.match(brief, /lookFor/)
  assert.match(brief, /证明了什么/)
  assert.match(brief, /没证明什么/)
  assert.match(brief, /请你看什么/)
  // 从可观察的事实起草，不把验收标准换个说法。
  assert.match(brief, /实际观察得到的可复核事实/)
  assert.match(brief, /不把验收标准换个说法/)
  assert.match(brief, /覆盖不到的行为或范围/)
  assert.match(brief, /先摊给用户看|先给用户看/)
  // 插件只做结构校验，不评分也不补写。
  assert.match(brief, /最多 300 字/)
  assert.match(brief, /不评好坏/)
  assert.match(brief, /不替你补写/)
  // 它只是唤醒，不是向用户发问。
  assert.doesNotMatch(brief, /？/)
})
