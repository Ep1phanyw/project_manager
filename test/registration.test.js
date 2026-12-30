import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../index.js'
import { checked, overallCheck } from './fixtures.js'

/**
 * 接线检查：装一次插件，确认命令与工具真的登记、卸载时真的移除。
 * 行为本身在 project-state 那一层测，这里不重复断言业务内容。
 */
function install(workspace, { services = {} } = {}) {
  const tools = []
  const commands = []
  const disposers = []

  const register = (list) => (definition) => {
    list.push(definition)
    return () => {
      const index = list.indexOf(definition)
      if (index >= 0) list.splice(index, 1)
    }
  }

  const ctx = {
    commands: { register: register(commands) },
    tools: { register: register(tools) },
    workingDirectory: { ensure: async () => workspace },
    get: (name) => services[name],
    effect(callback, label) {
      const dispose = callback()
      disposers.push({ label, dispose })
      return dispose
    },
  }

  apply(ctx, {})

  return { tools, commands, disposers }
}

function emptyWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), 'project_manager-'))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/**
 * 在工作区里造一张「已经画了一半的地图」：`.scratch/<名字>/map.md`。
 * 可以指定最后改动时间（多张地图按它排序），也可以顺带造一张决定工单。
 */
function writeMap(dir, name, { modifiedAt } = {}) {
  const projectDir = join(dir, '.scratch', name)
  mkdirSync(projectDir, { recursive: true })
  const map = join(projectDir, 'map.md')
  writeFileSync(map, `# ${name} 地图\n`, 'utf8')
  if (modifiedAt) utimesSync(map, new Date(modifiedAt), new Date(modifiedAt))
  return map
}

/** 假会话：武装按会话 id 记，所以每个用例都显式带一个，别跨用例混用。 */
let sessionSeq = 0
function fakeAgent() {
  sessionSeq += 1
  return { id: `registration-session-${sessionSeq}` }
}

/**
 * 装好插件并把一个会话武装起来：跑任意一次 /manager 都算武装，
 * 这里用「没有项目时的 status」（走引导，不碰项目）。
 */
async function installArmed(workspace, services = {}) {
  const installed = install(workspace, { services })
  const agent = fakeAgent()
  await installed.commands[0].handler({ rawInput: 'status', agent })
  return { ...installed, agent }
}

/** 假会话控制器记下的 nudge，按「一次调用一段文字」拼起来，方便整段断言。 */
function nudgedText(nudged) {
  return nudged
    .flatMap((request) => request.content ?? [])
    .map((block) => block.text)
    .join('\n')
}

/** 走到「待批准」的一个项目：裁决通知的用例都从这里起。 */
async function startAndPlan(tools, agent) {
  await tools
    .find((tool) => tool.name === 'manager_start')
    .execute({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) }, { agent })
  await tools
    .find((tool) => tool.name === 'manager_plan')
    .execute(
      { parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] },
      { agent },
    )
}

test('装好之后注册了 /manager 命令与七个工具', () => {
  const { tools, commands } = install('D:\\plugin')

  assert.equal(commands.length, 1)
  assert.equal(commands[0].name, 'manager')
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'manager_accept',
    'manager_block',
    'manager_flow_skill',
    'manager_plan',
    'manager_run',
    'manager_start',
    'manager_verify',
  ])
})

test('/manager 的十三个关键字一个没少：面板扩了边界，命令仍是兜底', () => {
  const { commands } = install('D:\\plugin')
  const hint = commands[0].input.hint

  for (const keyword of [
    'status',
    'approve',
    'reject',
    'confirm',
    'decline',
    'resolve',
    'accept',
    'abandon',
    'criteria',
    'migrate',
    'contract',
    'approve-criteria',
    'doctor',
  ]) {
    assert.match(hint, new RegExp('(^|[\\s|\\[])(' + keyword + ')(?=$|[\\s|\\]])'), keyword)
  }
  // 多项目时指定项目名那条用法也还在。
  assert.match(hint, /项目名/)
})

test('裸 /manager 的新建项目入口写在命令描述与提示里：不加参数也发现得了', () => {
  const { commands } = install('D:\\plugin')

  assert.match(commands[0].description, /裸 \/manager 开始新建项目/)
  assert.match(commands[0].description, /\/manager status.*看项目状态/)
  assert.match(commands[0].input.hint, /不带参数 = 新建项目/)
})

test('裸 /manager 就是新建项目入口：没有项目也排引导，而不是一句报错', async () => {
  const workspace = emptyWorkspace()
  try {
    const nudged = []
    const { commands } = install(workspace.dir, {
      services: {
        sessionController: {
          prompt: async (request) => {
            nudged.push(request)
          },
        },
      },
    })
    const agent = fakeAgent()

    for (const rawInput of ['', '   ']) {
      const result = await commands[0].handler({ rawInput, agent })
      assert.equal(result.kind, 'success', `${JSON.stringify(rawInput)} 应该走新建项目入口`)
      assert.match(result.text, /已开始新建项目流程/)
      assert.match(result.text, /还没有项目/)
      // 跑过任意一次 /manager，本会话就算武装了 —— 输出里要说出来。
      assert.match(result.text, /本会话已武装/)
    }

    // 每一次裸 /manager 都把「新建项目引导」排进本会话。
    assert.equal(nudged.length, 2)
    const brief = nudgedText([nudged[0]])
    assert.match(brief, /manager_flow_skill/)
    assert.match(brief, /wayfinder/)
    assert.match(brief, /manager_start/)
    assert.match(brief, /manager_plan/)
    assert.doesNotMatch(brief, /grill-with-docs/)
  } finally {
    workspace.cleanup()
  }
})

test('裸 /manager 的引导先看工作区现状：有约定文件与顶层条目时点名', async () => {
  const workspace = emptyWorkspace()
  try {
    // 有源码/文档但没有项目：新建项目引导仍要先读懂现状。
    writeFileSync(join(workspace.dir, 'README.md'), '# 已有仓库\n', 'utf8')
    const nudged = []
    const { commands } = install(workspace.dir, {
      services: {
        sessionController: {
          prompt: async (request) => {
            nudged.push(request)
          },
        },
      },
    })
    const result = await commands[0].handler({ rawInput: '', agent: fakeAgent() })

    assert.equal(result.kind, 'success', result.text)
    const brief = nudgedText(nudged)
    assert.match(brief, /README/)
    assert.match(brief, /AGENTS\.md/)
    assert.match(brief, /GLOSSARY\.md/)
    assert.match(brief, /docs\/adr/)
    assert.match(brief, /git/)
    assert.match(brief, /README\.md/, '顶层条目要列出来')
    assert.match(brief, /现状摘要/)
    assert.match(brief, /不要通读整个仓库的代码/, '没有项目时也不要通读代码')
  } finally {
    workspace.cleanup()
  }
})

test('裸 /manager 遇到画了一半的地图也照旧进新建流程：只提一句，不擅自接着解', async () => {
  const workspace = emptyWorkspace()
  try {
    writeMap(workspace.dir, 'flow-skills')
    // 决定工单故意写得「像有进度」：插件不该读它，也不该报还剩几张。
    const decisions = join(workspace.dir, '.scratch', 'flow-skills', 'decisions')
    mkdirSync(decisions, { recursive: true })
    writeFileSync(
      join(decisions, '01-open-ticket.md'),
      '# 01 还开着的决定\n\nType: grilling\nStatus: open\nBlocked by: 无\n',
      'utf8',
    )

    const nudged = []
    const { commands } = install(workspace.dir, {
      services: {
        sessionController: {
          prompt: async (request) => {
            nudged.push(request)
          },
        },
      },
    })
    const result = await commands[0].handler({ rawInput: '', agent: fakeAgent() })

    assert.equal(result.kind, 'success', result.text)
    assert.equal(nudged.length, 1, '新建项目引导要排进本会话')
    const brief = nudgedText(nudged)
    // 地图只提一句：要接着解的话由用户自己用 /manager <项目名> 指定。
    assert.match(brief, /flow-skills/)
    assert.match(brief, /\/manager <项目名>/)
    assert.doesNotMatch(brief, /Work through the map/, '裸 /manager 不擅自接着解')
    // 不读工单、不报进度。
    assert.doesNotMatch(brief, /01-open-ticket|Status: open|还剩|剩余/)
  } finally {
    workspace.cleanup()
  }
})

test('工作区已有项目时裸 /manager 先提一句，再照样进新建流程（不拦）', async () => {
  const workspace = emptyWorkspace()
  try {
    const nudged = []
    const { tools, commands, agent } = await installArmed(workspace.dir, {
      sessionController: {
        prompt: async (request) => {
          nudged.push(request)
        },
      },
    })
    await tools
      .find((tool) => tool.name === 'manager_start')
      .execute({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) }, { agent })

    // 同一工作区里还躺着一张地图：有项目时它也只是提一句，不接管流程。
    writeMap(workspace.dir, 'demo-map')

    nudged.length = 0
    const result = await commands[0].handler({ rawInput: '', agent })

    assert.equal(result.kind, 'success', result.text)
    // 先提一句已有项目，再进新建流程 —— 不是拦路，也不是看旧项目状态。
    assert.match(result.text, /这个工作区已有 1 个项目：demo/)
    assert.match(result.text, /已开始新建项目流程/)
    assert.doesNotMatch(result.text, /阶段：/, '裸 /manager 不再显示项目状态')

    // 引导真的排进了会话，正文里带着已有项目与地图的名字。
    assert.equal(nudged.length, 1)
    const brief = nudgedText(nudged)
    assert.match(brief, /已经有 1 个项目：demo/)
    assert.match(brief, /demo-map/)
    assert.match(brief, /manager_start/)
    assert.match(brief, /manager_plan/)
    assert.match(result.text, /主对话会先读已有项目文档/)
    assert.match(brief, /先读项目文档，不要通读代码/)
    assert.match(brief, /不要为了新建项目去读整个仓库的代码/)

    // 看状态仍然方便：/manager status 与 /manager <项目名> 都看得到。
    const status = await commands[0].handler({ rawInput: 'status', agent })
    assert.equal(status.kind, 'success', status.text)
    assert.match(status.text, /阶段：规划/)
    assert.match(status.text, /demo/)

    const named = await commands[0].handler({ rawInput: 'demo', agent })
    assert.equal(named.kind, 'success', named.text)
    assert.match(named.text, /阶段：规划/)
  } finally {
    workspace.cleanup()
  }
})

test('/manager status 在没有项目时只回一句「还没有项目」，不排流程', async () => {
  const workspace = emptyWorkspace()
  try {
    const nudged = []
    const { commands } = install(workspace.dir, {
      services: {
        sessionController: {
          prompt: async (request) => {
            nudged.push(request)
          },
        },
      },
    })
    const result = await commands[0].handler({ rawInput: 'status', agent: fakeAgent() })

    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text, /这个工作区还没有项目/)
    assert.match(result.text, /敲 \/manager 开始建一个/)
    assert.equal(nudged.length, 0, '看状态不排流程：建项目是裸 /manager 的事')
  } finally {
    workspace.cleanup()
  }
})

test('裸 /manager 的回话短：引导正文排进会话，不在回话里复读', async () => {
  const workspace = emptyWorkspace()
  try {
    const nudged = []
    const { commands } = install(workspace.dir, {
      services: {
        sessionController: {
          prompt: async (request) => {
            nudged.push(request)
          },
        },
      },
    })
    const result = await commands[0].handler({ rawInput: '', agent: fakeAgent() })

    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text, /已开始新建项目流程/)
    // 引导正文只排进会话一次；回话复读一遍只会把用户淹没。
    assert.doesNotMatch(result.text, /manager_start/)
    assert.equal(nudged.length, 1)
    assert.match(nudgedText(nudged), /manager_start/)
  } finally {
    workspace.cleanup()
  }
})

test('没有 sessionController 时裸 /manager 仍把引导正文交出来，不让流程断掉', async () => {
  const workspace = emptyWorkspace()
  try {
    // 这个安装没有 sessionController：排不进会话，就该把正文摊给用户。
    const { commands } = install(workspace.dir)
    const result = await commands[0].handler({ rawInput: '', agent: fakeAgent() })

    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text, /自动排进会话失败了/)
    assert.match(result.text, /manager_start/)
    assert.match(result.text, /manager_plan/)
  } finally {
    workspace.cleanup()
  }
})

test('裸 /manager 改了入口之后，其它关键字仍按原路：approve 没有项目时明确报错', async () => {
  const workspace = emptyWorkspace()
  try {
    const nudged = []
    const { commands } = install(workspace.dir, {
      services: {
        sessionController: {
          prompt: async (request) => {
            nudged.push(request)
          },
        },
      },
    })
    const result = await commands[0].handler({ rawInput: 'approve', agent: fakeAgent() })

    assert.equal(result.kind, 'error', result.text)
    assert.match(result.text, /还没有项目/)
    assert.equal(nudged.length, 0, '关键字分支不会去排新建项目引导')
  } finally {
    workspace.cleanup()
  }
})

test('/manager <项目名> 只找到地图、没有项目时，按那张地图接着解；名字对不上仍是原来的报错', async () => {
  const workspace = emptyWorkspace()
  try {
    writeMap(workspace.dir, 'older', { modifiedAt: '2026-11-20T03:00:00.000Z' })
    writeMap(workspace.dir, 'newest', { modifiedAt: '2026-12-01T02:00:00.000Z' })

    const { commands } = install(workspace.dir)
    const agent = fakeAgent()

    // 指定较旧的那张：进「接着解」，且不提另一张（明确选择优先于「最近改动」）。
    const picked = await commands[0].handler({ rawInput: 'older', agent })
    assert.equal(picked.kind, 'success', picked.text)
    assert.match(picked.text, /\.scratch\/older\/map\.md/)
    assert.match(picked.text, /Work through the map/)
    assert.doesNotMatch(picked.text, /\.scratch\/newest\/map\.md/)

    // 工作区里一张图都没对上：交回原话，不凭空引导。
    const missing = await commands[0].handler({ rawInput: 'nope', agent })
    assert.equal(missing.kind, 'error', missing.text)
    assert.match(missing.text, /找不到项目/)
  } finally {
    workspace.cleanup()
  }
})

test('计划里的「来源」能传进来、要真的存在、并写进 plan.md', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, agent } = await installArmed(workspace.dir)
    const start = tools.find((tool) => tool.name === 'manager_start')
    const plan = tools.find((tool) => tool.name === 'manager_plan')

    await start.execute({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) }, { agent })
    const issues = join(workspace.dir, '.scratch', 'demo', 'issues')
    mkdirSync(issues, { recursive: true })
    writeFileSync(join(issues, '01-do-login.md'), '# 做登录\n', 'utf8')

    const part = { title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }

    // 工具 schema 里必须有 origin，否则模型永远写不进「来源」。
    const params = plan.parameters.properties.parts.items.properties
    assert.ok(params.origin, 'manager_plan 的部分要接受 origin')

    await plan.execute({ parts: [{ ...part, origin: '01-do-login' }] }, { agent })
    assert.match(
      readFileSync(join(workspace.dir, '.scratch', 'demo', 'plan.md'), 'utf8'),
      /- 来源：01-do-login/,
    )

    await assert.rejects(
      plan.execute({ parts: [{ ...part, origin: '不存在的' }] }, { agent }),
      /来源/,
    )
  } finally {
    workspace.cleanup()
  }
})

test('/manager decline 只转发裁决给的动作，不自己猜打回谁', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands, agent } = await installArmed(workspace.dir)
    await tools
      .find((tool) => tool.name === 'manager_start')
      .execute({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) }, { agent })
    await tools
      .find((tool) => tool.name === 'manager_plan')
      .execute({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] }, { agent })
    await commands[0].handler({ rawInput: 'approve', agent })

    // 手写一条待确认记录：走子对话要平台能力，这里只验命令的转发与留痕。
    writeFileSync(
      join(workspace.dir, '.scratch', 'demo', 'parts.md'),
      [
        '# 部分记录',
        '',
        '## [P1] 第 1 次 · 2026-11-23T06:00:00.000Z',
        '',
        '- 状态：needs-user-verification',
        '',
        '### 摘要',
        '',
        '  看眼',
        '',
      ].join('\n'),
      'utf8',
    )

    const declined = await commands[0].handler({ rawInput: 'decline 不行', agent })
    assert.equal(declined.kind, 'success', declined.text)
    assert.match(declined.text, /已打回/)

    assert.match((await commands[0].handler({ rawInput: 'status', agent })).text, /用户打回/)
  } finally {
    workspace.cleanup()
  }
})

test('/manager approve 走用户路径，批准后阶段变成执行', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands, agent } = await installArmed(workspace.dir)
    const start = tools.find((tool) => tool.name === 'manager_start')
    const plan = tools.find((tool) => tool.name === 'manager_plan')

    await start.execute(
      { name: 'demo', goal: '做点事', acceptance: checked(['一条']) },
      { agent },
    )
    await plan.execute(
      { parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] },
      { agent },
    )

    assert.match((await commands[0].handler({ rawInput: 'status', agent })).text, /待批准/)

    const approved = await commands[0].handler({ rawInput: 'approve', agent })
    assert.equal(approved.kind, 'success')
    assert.match((await commands[0].handler({ rawInput: 'status', agent })).text, /执行/)

    // 没配整体检查时，自检要说一句「收尾少一层」。
    const doctor = await commands[0].handler({ rawInput: 'doctor', agent })
    assert.match(doctor.text, /收尾少一层/)
  } finally {
    workspace.cleanup()
  }
})

/**
 * 造一个「两个部分都停在待确认」的项目：逐部分确认的命令用例从这里起。
 * 走真实的 manager_start / manager_plan / approve，再手写 parts.md（派分要平台能力）。
 */
async function twoPendingProject(workspace) {
  const { tools, commands, agent } = await installArmed(workspace.dir)
  await tools
    .find((tool) => tool.name === 'manager_start')
    .execute({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) }, { agent })
  await tools.find((tool) => tool.name === 'manager_plan').execute(
    {
      parts: [
        { title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] },
        { title: '乙', files: ['b.js'], evidence: 'test', covers: ['AC-1'] },
      ],
    },
    { agent },
  )
  await commands[0].handler({ rawInput: 'approve', agent })

  writeFileSync(
    join(workspace.dir, '.scratch', 'demo', 'parts.md'),
    [
      '# 部分记录',
      '',
      '## [P1] 第 1 次 · 2026-11-23T06:00:00.000Z',
      '',
      '- 状态：needs-user-verification',
      '',
      '### 摘要',
      '',
      '  看眼甲',
      '',
      '## [P2] 第 1 次 · 2026-11-23T06:00:00.000Z',
      '',
      '- 状态：needs-user-verification',
      '',
      '### 摘要',
      '',
      '  看眼乙',
      '',
    ].join('\n'),
    'utf8',
  )

  return { commands, agent }
}

test('/manager confirm P1 只确认 P1；不存在的编号明确拒绝；只剩一个时旧写法照旧', async () => {
  const workspace = emptyWorkspace()
  try {
    const { commands, agent } = await twoPendingProject(workspace)

    // 多个待确认时，状态文本逐条列出，不再只报一句「记录坏了」。
    const before = await commands[0].handler({ rawInput: 'status', agent })
    assert.match(before.text, /P1「甲」/)
    assert.match(before.text, /P2「乙」/)
    assert.match(before.text, /编号/)

    // 不带编号：列出编号并要求指名，不替用户挑一个。
    const unnamed = await commands[0].handler({ rawInput: 'confirm', agent })
    assert.equal(unnamed.kind, 'error')
    assert.match(unnamed.text, /P1、P2/)
    assert.match(unnamed.text, /编号/)

    const missing = await commands[0].handler({ rawInput: 'confirm P9', agent })
    assert.equal(missing.kind, 'error')
    assert.match(missing.text, /计划里没有部分「P9」/)

    const confirmed = await commands[0].handler({ rawInput: 'confirm P1', agent })
    assert.equal(confirmed.kind, 'success', confirmed.text)
    assert.match(confirmed.text, /部分 P1 已确认/)

    // 只动了 P1：P2 还在等，P1 已确认。
    const after = await commands[0].handler({ rawInput: 'status', agent })
    assert.match(after.text, /P1  甲[^\n]*用户已确认/)
    assert.match(after.text, /P2  乙[^\n]*待确认/)

    // 只剩一个待确认时，不带编号的旧写法照旧管用。
    const single = await commands[0].handler({ rawInput: 'confirm', agent })
    assert.equal(single.kind, 'success', single.text)
    assert.match(single.text, /部分 P2 已确认/)
  } finally {
    workspace.cleanup()
  }
})

test('/manager decline P2 按钮太小 只打回 P2，理由原话进记录', async () => {
  const workspace = emptyWorkspace()
  try {
    const { commands, agent } = await twoPendingProject(workspace)

    // 不带编号且多个待确认：同样要求指名。
    const unnamed = await commands[0].handler({ rawInput: 'decline 不行', agent })
    assert.equal(unnamed.kind, 'error')
    assert.match(unnamed.text, /P1、P2/)

    const declined = await commands[0].handler({ rawInput: 'decline P2 按钮太小', agent })
    assert.equal(declined.kind, 'success', declined.text)
    assert.match(declined.text, /部分 P2 已打回/)

    const status = await commands[0].handler({ rawInput: 'status', agent })
    assert.match(status.text, /P1  甲[^\n]*待确认/)
    assert.match(status.text, /P2  乙[^\n]*用户打回/)

    // 理由原话落盘：重派时子对话看到的就是这句。
    assert.match(
      readFileSync(join(workspace.dir, '.scratch', 'demo', 'parts.md'), 'utf8'),
      /按钮太小/,
    )
  } finally {
    workspace.cleanup()
  }
})

// ── 裁决通知：命令路径 ─────────────────────────────────────

test('命令里做完用户裁决后，主对话收到一行带「请接着派分」的通知', async () => {
  const workspace = emptyWorkspace()
  try {
    const nudged = []
    const { tools, commands, agent } = await installArmed(workspace.dir, {
      sessionController: {
        prompt: async (request) => {
          nudged.push(request)
        },
      },
    })
    await startAndPlan(tools, agent)

    // 武装那一次也排过一条引导；这里只看裁决通知。
    nudged.length = 0
    const approved = await commands[0].handler({ rawInput: 'approve', agent })

    assert.equal(approved.kind, 'success', approved.text)
    assert.equal(nudged.length, 1, '一次裁决只发一次通知')
    assert.equal(nudged[0].sessionId, agent.id, '通知排进当前会话')
    assert.equal(nudged[0].mode, 'queue')
    const text = nudgedText(nudged)
    assert.match(text, /用户刚在命令里批准了计划/)
    assert.match(text, /（项目 demo）/)
    assert.match(text, /请接着派分/)
  } finally {
    workspace.cleanup()
  }
})

test('打回的通知带上理由原话：主对话知道要带着什么重新派', async () => {
  const workspace = emptyWorkspace()
  try {
    const nudged = []
    const { tools, commands, agent } = await installArmed(workspace.dir, {
      sessionController: {
        prompt: async (request) => {
          nudged.push(request)
        },
      },
    })
    await startAndPlan(tools, agent)

    nudged.length = 0
    const rejected = await commands[0].handler({ rawInput: 'reject 第二部分太粗', agent })

    assert.equal(rejected.kind, 'success', rejected.text)
    const text = nudgedText(nudged)
    assert.match(text, /用户刚在命令里驳回了计划/)
    assert.match(text, /理由：「第二部分太粗」/)
    assert.match(text, /重新提交批准/)
  } finally {
    workspace.cleanup()
  }
})

test('失败的裁决不发通知：驳回没写理由时主对话不被打扰', async () => {
  const workspace = emptyWorkspace()
  try {
    const nudged = []
    const { tools, commands, agent } = await installArmed(workspace.dir, {
      sessionController: {
        prompt: async (request) => {
          nudged.push(request)
        },
      },
    })
    await startAndPlan(tools, agent)

    nudged.length = 0
    const rejected = await commands[0].handler({ rawInput: 'reject', agent })

    assert.equal(rejected.kind, 'error')
    assert.equal(nudged.length, 0, '裁决失败不该通知模型')
  } finally {
    workspace.cleanup()
  }
})

test('找不到会话时把裁决记成「待通知」，下一次工具调用带回并清掉', async () => {
  const workspace = emptyWorkspace()
  try {
    // 这个安装没有 sessionController：命令拿不到会话。
    const { tools, commands, agent } = await installArmed(workspace.dir)
    await startAndPlan(tools, agent)

    const approved = await commands[0].handler({ rawInput: 'approve', agent })

    // 通知发不出去不影响裁决本身。
    assert.equal(approved.kind, 'success', approved.text)
    const noticeFile = join(workspace.dir, '.scratch', 'demo', '.notice')
    assert.ok(existsSync(noticeFile), '找不到会话时要记一笔待通知')
    assert.match(readFileSync(noticeFile, 'utf8'), /用户刚在命令里批准了计划/)

    // 下一次工具调用把「这期间用户做过什么、请接着做什么」带回来。
    const block = tools.find((tool) => tool.name === 'manager_block')
    const carried = await block.execute({}, { agent })
    const carriedText = carried.text
    assert.ok(carriedText.startsWith('这期间用户直接做了裁决'), carriedText)
    assert.match(carriedText, /待通知/)
    assert.match(carriedText, /用户刚在命令里批准了计划/)
    assert.equal(existsSync(noticeFile), false, '带回之后要清掉')

    // 只带一次：下一次调用不再重复。
    const again = await block.execute({}, { agent })
    assert.doesNotMatch(again.text, /待通知/)
  } finally {
    workspace.cleanup()
  }
})

test('/manager reject 驳回后回到规划，并记下理由', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands, agent } = await installArmed(workspace.dir)
    await tools
      .find((tool) => tool.name === 'manager_start')
      .execute({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) }, { agent })
    await tools
      .find((tool) => tool.name === 'manager_plan')
      .execute({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] }, { agent })

    const rejected = await commands[0].handler({
      rawInput: 'reject 第二部分太粗',
      agent,
    })

    assert.equal(rejected.kind, 'success')

    const status = await commands[0].handler({ rawInput: 'status', agent })
    assert.match(status.text, /规划/)
    assert.match(status.text, /第二部分太粗/)
  } finally {
    workspace.cleanup()
  }
})

test('计划里的来源必须真的存在，写错编号会被拒', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, agent } = await installArmed(workspace.dir)
    const start = tools.find((tool) => tool.name === 'manager_start')
    const plan = tools.find((tool) => tool.name === 'manager_plan')

    await start.execute({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) }, { agent })

    mkdirSync(join(workspace.dir, '.scratch', 'demo', 'issues'), { recursive: true })
    writeFileSync(join(workspace.dir, '.scratch', 'demo', 'issues', '03-do-thing.md'), '# 03\n')

    await plan.execute(
      { parts: [{ title: '甲', origin: '03', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] },
      { agent },
    )

    await assert.rejects(
      () =>
        plan.execute(
          { parts: [{ title: '乙', origin: '99', files: ['b.js'], evidence: 'test', covers: ['AC-1'] }] },
          { agent },
        ),
      /99/,
    )
  } finally {
    workspace.cleanup()
  }
})

test('多个项目时用 @项目名 指定，驳回不会因为「有多个项目」而变成死路', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands, agent } = await installArmed(workspace.dir)
    const start = tools.find((tool) => tool.name === 'manager_start')
    const plan = tools.find((tool) => tool.name === 'manager_plan')

    for (const name of ['one', 'two']) {
      await start.execute({ name, goal: '做点事', acceptance: checked(['一条']) }, { agent })
      await plan.execute(
        { project: name, parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] },
        { agent },
      )
    }

    const result = await commands[0].handler({ rawInput: 'reject @two 太粗了', agent })

    assert.equal(result.kind, 'success', result.text)
  } finally {
    workspace.cleanup()
  }
})

test('查询阻塞报告时「没有阻塞」是正常结果，不是错误', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, agent } = await installArmed(workspace.dir)
    const start = tools.find((tool) => tool.name === 'manager_start')
    const block = tools.find((tool) => tool.name === 'manager_block')

    await start.execute({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) }, { agent })

    const result = await block.execute({ project: 'demo' }, { agent })

    assert.match(result?.content?.[0]?.text ?? JSON.stringify(result), /没有部分处于阻塞/)
  } finally {
    workspace.cleanup()
  }
})

test('没有子对话能力时：规划照常，派分直接说明跑不了', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands, agent } = await installArmed(workspace.dir)
    const start = tools.find((tool) => tool.name === 'manager_start')
    const plan = tools.find((tool) => tool.name === 'manager_plan')
    const run = tools.find((tool) => tool.name === 'manager_run')

    // install 的假 ctx 没有 subagents：这就是「本环境没有子对话能力」。
    await start.execute({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) }, { agent })
    await plan.execute(
      { parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] },
      { agent },
    )
    await commands[0].handler({ rawInput: 'approve', agent })

    await assert.rejects(() => run.execute({}, { agent }), /子对话能力/)

    // 规划与看状态都还在。
    const status = await commands[0].handler({ rawInput: 'status', agent })
    assert.match(status.text, /demo/)
  } finally {
    workspace.cleanup()
  }
})

test('技能注册抛错不会把整个插件拖下水', () => {
  const workspace = emptyWorkspace()
  try {
    const tools = []
    const commands = []
    const disposers = []
    const register = (list) => (definition) => {
      list.push(definition)
      return () => {}
    }

    const ctx = {
      commands: { register: register(commands) },
      tools: { register: register(tools) },
      workingDirectory: { ensure: async () => workspace.dir },
      get: (name) =>
        name === 'skills'
          ? {
              register() {
                throw new Error('invalid skill name')
              },
              async list() {
                return []
              },
            }
          : undefined,
      effect(callback, label) {
        const dispose = callback()
        disposers.push({ label, dispose })
        return () => {}
      },
    }

    assert.doesNotThrow(() => apply(ctx))
    assert.equal(commands.length, 1, '技能挂了，命令还得在')
    assert.equal(tools.length, 7)
  } finally {
    workspace.cleanup()
  }
})

test('/manager doctor 在没有项目时也能跑，并报出能力、结论与武装状态', async () => {
  const workspace = emptyWorkspace()
  try {
    const { commands } = install(workspace.dir)
    const agent = fakeAgent()

    // doctor 自己也是 /manager 的一次调用：跑完这个会话就武装了，所以要报「已武装」。
    const result = await commands[0].handler({ rawInput: 'doctor', agent })

    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text, /manager 自检/)
    assert.match(result.text, /DSH 版本/)
    assert.match(result.text, /能力：/)
    assert.match(result.text, /结论：/)
    assert.match(result.text, /会话武装：本会话已武装/)
  } finally {
    workspace.cleanup()
  }
})

test('插件卸载后命令与工具都不再注册', () => {
  const { tools, commands, disposers } = install('D:\\plugin')

  assert.equal(commands.length, 1)
  assert.equal(tools.length, 7)
  assert.equal(disposers.length, 8)

  for (const { dispose } of disposers) dispose()

  assert.equal(commands.length, 0)
  assert.equal(tools.length, 0)
})

// ── 检查声明：立项、状态、批准与单条批准的命令 / 工具接线 ─────

test('状态与批准回话摊开检查声明；单独批准列出这次收下的新声明', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands, agent } = await installArmed(workspace.dir)
    const start = tools.find((tool) => tool.name === 'manager_start')
    const plan = tools.find((tool) => tool.name === 'manager_plan')

    await start.execute({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) }, { agent })

    const acceptancePath = join(workspace.dir, '.scratch', 'demo', 'acceptance.md')
    const written = readFileSync(acceptancePath, 'utf8')
    assert.match(written, /- 证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）/)
    assert.match(written, /- 没证明什么：没有覆盖命令 check 之外的其它行为/)

    await plan.execute(
      { parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] },
      { agent },
    )

    // 批准前看状态：检查与声明原文都在，并写明同意计划 = 同意每条检查及其声明。
    const before = await commands[0].handler({ rawInput: 'status', agent })
    assert.match(before.text, /证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）/)
    assert.match(before.text, /没证明什么：没有覆盖命令 check 之外的其它行为/)
    assert.match(before.text, /同意计划 = 同意每条检查及其声明/)

    // 批准回话同样摊开收下的检查与声明，不只是一句「已批准」。
    const approved = await commands[0].handler({ rawInput: 'approve', agent })
    assert.equal(approved.kind, 'success')
    assert.match(approved.text, /计划已批准/)
    assert.match(approved.text, /证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）/)
    assert.match(approved.text, /没证明什么：没有覆盖命令 check 之外的其它行为/)
    assert.match(approved.text, /同意计划 = 同意每条检查及其声明/)

    // 只改「证明了什么」：状态标成待批准，单独批准的回话列出这次收下的新声明。
    writeFileSync(
      acceptancePath,
      written.replace(
        '- 证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）',
        '- 证明了什么：命令 check 的退出码是 0，且输出里有通过字样',
      ),
      'utf8',
    )
    // 状态里要能看到刚改过的新声明原文 —— 不能只报一句「待批准」。
    const changed = await commands[0].handler({ rawInput: 'status', agent })
    assert.match(changed.text, /待批准（检查或声明刚改过）/)
    assert.match(changed.text, /证明了什么：命令 check 的退出码是 0，且输出里有通过字样/)
    assert.match(changed.text, /没证明什么：没有覆盖命令 check 之外的其它行为/)

    const approvedAgain = await commands[0].handler({ rawInput: 'approve-criteria AC-1', agent })
    assert.equal(approvedAgain.kind, 'success', approvedAgain.text)
    assert.match(approvedAgain.text, /已批准这些标准的检查：AC-1/)
    assert.match(approvedAgain.text, /证明了什么：命令 check 的退出码是 0，且输出里有通过字样/)
    assert.match(approvedAgain.text, /没证明什么：没有覆盖命令 check 之外的其它行为/)
  } finally {
    workspace.cleanup()
  }
})

test('/manager approve 拒绝缺声明的计划并点名，不写批准；状态里标成旧检查', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands, agent } = await installArmed(workspace.dir)
    const start = tools.find((tool) => tool.name === 'manager_start')
    const plan = tools.find((tool) => tool.name === 'manager_plan')
    await start.execute({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) }, { agent })
    await plan.execute(
      { parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] },
      { agent },
    )

    // 把两条声明抹掉：读回成没有声明的旧检查（格式仍是 2，不迁移、不补默认文案）。
    const acceptancePath = join(workspace.dir, '.scratch', 'demo', 'acceptance.md')
    const legacy = readFileSync(acceptancePath, 'utf8')
      .split('\n')
      .filter((line) => !/^- (证明了什么|没证明什么|请你看什么)：/.test(line))
      .join('\n')
    writeFileSync(acceptancePath, legacy, 'utf8')
    const projectPath = join(workspace.dir, '.scratch', 'demo', 'project.md')
    const before = readFileSync(projectPath, 'utf8')

    const refused = await commands[0].handler({ rawInput: 'approve', agent })
    assert.equal(refused.kind, 'error')
    assert.match(refused.text, /一条/)
    assert.match(refused.text, /证明了什么/)
    assert.match(refused.text, /没证明什么/)
    assert.match(refused.text, /approve-criteria|approve 批准计划/)
    assert.equal(readFileSync(projectPath, 'utf8'), before, '拒绝时一字不写，不落批准记录')

    const status = await commands[0].handler({ rawInput: 'status', agent })
    assert.match(status.text, /证明了什么：未声明证明范围（旧检查）/)
    assert.match(status.text, /没证明什么：未声明证明范围（旧检查）/)
    assert.match(status.text, /缺检查声明：AC-1/)
    assert.match(status.text, /阶段：待批准/)
    assert.match(before, /格式：2/)
    assert.match(readFileSync(acceptancePath, 'utf8'), /^# 验收标准/m)
  } finally {
    workspace.cleanup()
  }
})

test('manager_start 工具拒绝缺声明的新项目并点名，不落盘', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, agent } = await installArmed(workspace.dir)
    const start = tools.find((tool) => tool.name === 'manager_start')

    await assert.rejects(
      () =>
        start.execute(
          {
            name: 'demo',
            goal: '做点事',
            acceptance: [{ text: '界面好看', check: { kind: 'judgement' } }],
          },
          { agent },
        ),
      (error) => {
        assert.match(error.message, /界面好看/)
        assert.match(error.message, /请你看什么/)
        return true
      },
    )
    assert.equal(existsSync(join(workspace.dir, '.scratch', 'demo')), false)
  } finally {
    workspace.cleanup()
  }
})

test('整体核对接线：立项收带声明的检查对象；改声明后 /manager approve 直接重批并摊开新声明', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands, agent } = await installArmed(workspace.dir)
    const start = tools.find((tool) => tool.name === 'manager_start')
    const plan = tools.find((tool) => tool.name === 'manager_plan')
    const verify = overallCheck('node test/run.js')

    // 只传纯命令字符串：工具直接拒绝并点名，不落盘。
    await assert.rejects(
      () =>
        start.execute(
          { name: 'bad', goal: '做点事', acceptance: checked(['一条']), verify: 'node test/run.js' },
          { agent },
        ),
      (error) => {
        assert.match(error.message, /整体核对/)
        assert.match(error.message, /检查对象/)
        return true
      },
    )
    assert.equal(existsSync(join(workspace.dir, '.scratch', 'bad')), false)

    await start.execute(
      { name: 'demo', goal: '做点事', acceptance: checked(['一条']), verify },
      { agent },
    )
    const projectPath = join(workspace.dir, '.scratch', 'demo', 'project.md')
    const written = readFileSync(projectPath, 'utf8')
    assert.match(written, /## 核对/)
    assert.match(written, /命令：node test\/run\.js/)
    assert.match(written, /证明了什么：命令 node test\/run\.js 跑过且退出码为 0/)
    assert.match(written, /没证明什么：没有覆盖这条整体核对之外的其它行为/)

    const planned = await plan.execute(
      { parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] },
      { agent },
    )
    assert.match(planned.text, /整体核对/)
    assert.match(planned.text, /证明了什么：命令 node test\/run\.js 跑过且退出码为 0/)
    assert.match(planned.text, /没证明什么：没有覆盖这条整体核对之外的其它行为/)

    // 批准回话也摊开整体核对的命令与声明。
    const approved = await commands[0].handler({ rawInput: 'approve', agent })
    assert.equal(approved.kind, 'success', approved.text)
    assert.match(approved.text, /整体核对/)
    assert.match(approved.text, /证明了什么：命令 node test\/run\.js 跑过且退出码为 0/)
    assert.match(approved.text, /没证明什么：没有覆盖这条整体核对之外的其它行为/)

    const before = readFileSync(projectPath, 'utf8')
    // 「## 标准」里的那条批准记录：`- AC-1 <指纹> <批准时间> <变过时间>`。
    // 注意别拿 `- AC-1 在`（编号登记）冒充它。
    const standardLine = before
      .split('\n')
      .find((line) => /^- AC-1 [0-9a-f]{4,64} /.test(line))
    assert.ok(standardLine, '批准后应有 AC-1 的检查批准记录')
    assert.match(before, /整体核对批准：/)

    // 只改整体核对的「证明了什么」：状态回到待批准，新声明可见。
    writeFileSync(
      projectPath,
      before.replace(
        '证明了什么：命令 node test/run.js 跑过且退出码为 0',
        '证明了什么：命令 node test/run.js 跑过，退出码 0 且输出里有 pass',
      ),
      'utf8',
    )
    const changed = await commands[0].handler({ rawInput: 'status', agent })
    assert.match(changed.text, /待批准/)
    assert.match(changed.text, /整体核对在这次批准之后被改过/)
    assert.match(changed.text, /证明了什么：命令 node test\/run\.js 跑过，退出码 0 且输出里有 pass/)

    // 不重交计划，直接 /manager approve 重批：追加批准记录、只重钉整体核对。
    const reapproved = await commands[0].handler({ rawInput: 'approve', agent })
    assert.equal(reapproved.kind, 'success', reapproved.text)
    assert.match(reapproved.text, /整体核对已重新批准/)
    assert.match(reapproved.text, /证明了什么：命令 node test\/run\.js 跑过，退出码 0 且输出里有 pass/)
    assert.match(reapproved.text, /没证明什么：没有覆盖这条整体核对之外的其它行为/)

    const after = readFileSync(projectPath, 'utf8')
    assert.equal(
      after.split('\n').find((line) => /^- AC-1 [0-9a-f]{4,64} /.test(line)),
      standardLine,
      '重批整体核对不改 AC 检查的批准记录',
    )
    assert.equal(
      (after.match(/^- \S+ 批准$/gm) ?? []).length,
      2,
      '追加了一条批准记录',
    )
    assert.match((await commands[0].handler({ rawInput: 'status', agent })).text, /执行/)
  } finally {
    workspace.cleanup()
  }
})

test('/manager 重批整体核对保留待批准的 AC 检查：先重批计划，再单独批准', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands, agent } = await installArmed(workspace.dir)
    const start = tools.find((tool) => tool.name === 'manager_start')
    const plan = tools.find((tool) => tool.name === 'manager_plan')
    await start.execute(
      {
        name: 'demo',
        goal: '做点事',
        acceptance: checked(['一条']),
        verify: overallCheck('node test/run.js'),
      },
      { agent },
    )
    await plan.execute(
      { parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] },
      { agent },
    )
    assert.equal((await commands[0].handler({ rawInput: 'approve', agent })).kind, 'success')

    const projectPath = join(workspace.dir, '.scratch', 'demo', 'project.md')
    const acceptancePath = join(workspace.dir, '.scratch', 'demo', 'acceptance.md')
    const before = readFileSync(projectPath, 'utf8')
    // 「## 标准」里的批准记录（指纹 + 时间），不是「- AC-1 在」那条编号登记。
    const acLine = before.split('\n').find((line) => /^- AC-1 [0-9a-f]{4,64} /.test(line))
    assert.ok(acLine, '批准后应有 AC-1 的检查批准记录')

    // 同时改：AC-1 的声明（这一条待批准）与整体核对的声明（当前计划批准失效）。
    writeFileSync(
      acceptancePath,
      readFileSync(acceptancePath, 'utf8').replace(
        '- 证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）',
        '- 证明了什么：命令 check 的退出码是 0，且输出里有通过字样',
      ),
      'utf8',
    )
    writeFileSync(
      projectPath,
      before.replace(
        '没证明什么：没有覆盖这条整体核对之外的其它行为',
        '没证明什么：没有覆盖这条整体核对之外的其它行为，也没验证浏览器里的点击',
      ),
      'utf8',
    )

    const pending = await commands[0].handler({ rawInput: 'status', agent })
    assert.match(pending.text, /整体核对在这次批准之后被改过/)
    assert.match(pending.text, /待批准的检查：AC-1/)

    // 失效期间单条检查批准被挡住 —— 整体核对只走计划批准契约。
    const blocked = await commands[0].handler({ rawInput: 'approve-criteria AC-1', agent })
    assert.equal(blocked.kind, 'error')
    assert.match(blocked.text, /整体核对/)
    assert.match(blocked.text, /重新批准/)

    // 不重交计划，直接 /manager approve 重批：只重钉整体核对，待批准的 AC 检查原样留着。
    const reapproved = await commands[0].handler({ rawInput: 'approve', agent })
    assert.equal(reapproved.kind, 'success', reapproved.text)
    assert.match(reapproved.text, /整体核对已重新批准/)
    assert.match(reapproved.text, /证明了什么：命令 node test\/run\.js 跑过且退出码为 0/)
    assert.match(
      reapproved.text,
      /没证明什么：没有覆盖这条整体核对之外的其它行为，也没验证浏览器里的点击/,
    )
    const afterReapprove = readFileSync(projectPath, 'utf8')
    assert.equal(
      afterReapprove.split('\n').find((line) => /^- AC-1 [0-9a-f]{4,64} /.test(line)),
      acLine,
      '重批整体核对不改 AC-1 的批准记录（仍按旧声明的时间与指纹留着）',
    )
    const stillPending = await commands[0].handler({ rawInput: 'status', agent })
    assert.match(stillPending.text, /待批准的检查：AC-1/)
    assert.doesNotMatch(stillPending.text, /整体核对在这次批准之后被改过/)

    // 再单独批准 AC-1：这一步才把这一条的批准指纹换成新声明。
    const criteria = await commands[0].handler({ rawInput: 'approve-criteria AC-1', agent })
    assert.equal(criteria.kind, 'success', criteria.text)
    assert.match(criteria.text, /已批准这些标准的检查：AC-1/)
    assert.match(criteria.text, /证明了什么：命令 check 的退出码是 0，且输出里有通过字样/)
    const afterCriteria = readFileSync(projectPath, 'utf8')
    assert.notEqual(
      afterCriteria.split('\n').find((line) => /^- AC-1 [0-9a-f]{4,64} /.test(line)),
      acLine,
      '单独批准后 AC-1 的批准记录换成新声明',
    )
    assert.doesNotMatch(
      (await commands[0].handler({ rawInput: 'status', agent })).text,
      /待批准的检查：AC-1/,
    )
  } finally {
    workspace.cleanup()
  }
})
