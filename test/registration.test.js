import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../index.js'
import { checked } from './fixtures.js'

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

test('/manager 在还没有项目时给出建项目的流程，而不是一句报错', async () => {
  const workspace = emptyWorkspace()
  try {
    const { commands } = install(workspace.dir)
    const agent = fakeAgent()

    for (const rawInput of ['', 'status', '  status  ']) {
      const result = await commands[0].handler({ rawInput, agent })
      assert.equal(result.kind, 'success', `${JSON.stringify(rawInput)} 应该走引导`)
      assert.match(result.text, /还没有项目/)
      // 流程第一步是 wayfinder：grill 已退役，引导里只该出现新的三步。
      assert.match(result.text, /wayfinder/)
      assert.doesNotMatch(result.text, /grill-with-docs/)
      assert.match(result.text, /manager_plan/)
      // 跑过任意一次 /manager，本会话就算武装了 —— 输出里要说出来。
      assert.match(result.text, /本会话已武装/)
    }
  } finally {
    workspace.cleanup()
  }
})

test('零张地图时三步流程照旧，棕地调查（先读懂现状）也还在', async () => {
  const workspace = emptyWorkspace()
  try {
    // 有源码/文档但没有地图：还是「从零开始立项」那条路。
    writeFileSync(join(workspace.dir, 'README.md'), '# 已有仓库\n', 'utf8')
    const { commands } = install(workspace.dir)
    const result = await commands[0].handler({ rawInput: 'status', agent: fakeAgent() })

    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text, /1\. 用 manager_flow_skill 取 wayfinder/)
    assert.match(result.text, /读懂它现在是什么/)
  } finally {
    workspace.cleanup()
  }
})

test('/manager 认得出画了一半的地图：一张地图时换成「接着解」短引导', async () => {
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
    // 短引导：地图路径 + 用 wayfinder 的 Work through the map 接着解 + 解完进 to-spec。
    assert.match(result.text, /\.scratch\/flow-skills\/map\.md/)
    assert.match(result.text, /Work through the map/)
    assert.match(result.text, /to-spec/)
    // 不再打三步流程，也不再打棕地调查。
    assert.doesNotMatch(result.text, /1\. 用 manager_flow_skill 取 wayfinder/)
    assert.doesNotMatch(result.text, /读懂它现在是什么/)
    // 不读工单、不报进度。
    assert.doesNotMatch(result.text, /01-open-ticket|Status: open|还剩|剩余/)

    // nudge 保留：短引导真的排进了会话。
    assert.equal(nudged.length, 1, '接着解时也要把引导排进本会话')
    const text = nudged[0].content.map((item) => item.text).join('\n')
    assert.match(text, /\.scratch\/flow-skills\/map\.md/)
    assert.match(text, /Work through the map/)
  } finally {
    workspace.cleanup()
  }
})

test('/manager 遇到多张地图：按最后改动时间倒序列出来，让用户用 /manager <项目名> 指定', async () => {
  const workspace = emptyWorkspace()
  try {
    writeMap(workspace.dir, 'older', { modifiedAt: '2026-11-20T03:00:00.000Z' })
    writeMap(workspace.dir, 'newest', { modifiedAt: '2026-12-01T02:00:00.000Z' })

    const { commands } = install(workspace.dir)
    const result = await commands[0].handler({ rawInput: 'status', agent: fakeAgent() })

    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text, /2 张/)
    assert.match(result.text, /\/manager <项目名>/)
    assert.match(result.text, /\.scratch\/newest\/map\.md/)
    assert.match(result.text, /\.scratch\/older\/map\.md/)
    assert.match(result.text, /2026-12-01T02:00:00\.000Z/)

    const newest = result.text.indexOf('newest')
    const older = result.text.indexOf('older')
    assert.ok(newest > 0 && older > newest, '最近改动过的排在前面')
    // 不替用户挑：不出现推荐。
    assert.doesNotMatch(result.text, /推荐/)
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

test('已经有项目时 /manager 照旧显示项目状态，不提地图', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands, agent } = await installArmed(workspace.dir)
    await tools
      .find((tool) => tool.name === 'manager_start')
      .execute({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) }, { agent })

    // 同一工作区里还躺着一张地图：项目一旦立起来，地图就不再提。
    writeMap(workspace.dir, 'demo')

    const result = await commands[0].handler({ rawInput: '', agent })
    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text, /demo/)
    assert.match(result.text, /规划/)
    assert.doesNotMatch(result.text, /接着解|Work through the map|map\.md/)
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

    assert.match((await commands[0].handler({ rawInput: '', agent })).text, /用户打回/)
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

    assert.match((await commands[0].handler({ rawInput: '', agent })).text, /待批准/)

    const approved = await commands[0].handler({ rawInput: 'approve', agent })
    assert.equal(approved.kind, 'success')
    assert.match((await commands[0].handler({ rawInput: '', agent })).text, /执行/)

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

    const status = await commands[0].handler({ rawInput: '', agent })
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
    const status = await commands[0].handler({ rawInput: '', agent })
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
