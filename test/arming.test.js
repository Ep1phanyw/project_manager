import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../index.js'
import { createSessionArming, doctorReport } from '../lib/host.js'
import { PANEL_PREFIX } from '../lib/panel-routes.js'
import { checked } from './fixtures.js'

/**
 * 会话武装：插件只认 `/manager`。
 *
 * 这里测的是接线面 —— 装一次插件、用几个假会话（`{ id }`）走命令与工具，
 * 看不武装时被拒、武装后放行、新会话与重启后重新授权这几件事。
 * 工具自己的契约文案在 `test/tool-defs.test.js`；这里只看「谁被拦下、谁被放行」。
 */

function emptyWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), 'project_manager-arming-'))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/** 装一次插件。`services` 是 ctx.get(name) 能拿到的服务；`webServer` 收面板路由。 */
function install(workspace, { webServer, services = {} } = {}) {
  const tools = []
  const commands = []
  const routes = []

  const ctx = {
    commands: {
      register: (definition) => {
        commands.push(definition)
        return () => {}
      },
    },
    tools: {
      register: (definition) => {
        tools.push(definition)
        return () => {}
      },
    },
    workingDirectory: { ensure: async () => workspace },
    get: (name) =>
      name === 'webServer'
        ? webServer ?? { register: (route) => routes.push(route) }
        : (services[name] ?? undefined),
    effect(callback) {
      return callback()
    },
  }

  apply(ctx, {})

  return { tools, commands, routes }
}

const DEMO = { name: 'demo', goal: '做点事', acceptance: checked(['一条']) }

function toolOf(tools, name) {
  const found = tools.find((tool) => tool.name === name)
  assert.ok(found, `没有注册工具 ${name}`)
  return found
}

test('没跑过 /manager 的会话里七个工具全被拒，并提示先在本会话运行 /manager', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools } = install(workspace.dir)
    const agent = { id: 'never-ran-manager' }

    assert.equal(tools.length, 7)
    for (const tool of tools) {
      await assert.rejects(
        () => tool.execute({}, { agent }),
        (error) => {
          assert.match(
            error.message,
            /先在本会话运行 \/manager/,
            `${tool.name} 在未武装的会话里必须被拒`,
          )
          return true
        },
      )
    }
  } finally {
    workspace.cleanup()
  }
})

test('/manager 武装本会话：输出里有「本会话已武装」，之后工具放行', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands } = install(workspace.dir)
    const agent = { id: 'main-session' }

    const result = await commands[0].handler({ rawInput: 'status', agent })

    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text, /本会话已武装/)

    // 放行是真的放行：能建项目，能取流程技能正文。
    await toolOf(tools, 'manager_start').execute(DEMO, { agent })
    const flow = await toolOf(tools, 'manager_flow_skill').execute({ name: 'wayfinder' }, { agent })
    assert.ok(flow.text.length > 100)
  } finally {
    workspace.cleanup()
  }
})

test('同一个工作区的另一个会话（含 spawn 出来的子会话）依旧被拒', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands } = install(workspace.dir)
    const main = { id: 'main-session' }
    const child = { id: 'spawn-child' }

    await commands[0].handler({ rawInput: 'status', agent: main })
    await toolOf(tools, 'manager_start').execute(DEMO, { agent: main })

    // 子对话是新的 session，天然未武装：工具一律被拒。
    await assert.rejects(
      () => toolOf(tools, 'manager_flow_skill').execute({ name: 'to-spec' }, { agent: child }),
      /先在本会话运行 \/manager/,
    )

    // 它自己跑一次 /manager 才放行 —— 武装不继承，也不从父会话传下来。
    await commands[0].handler({ rawInput: 'status', agent: child })
    const got = await toolOf(tools, 'manager_flow_skill').execute({ name: 'to-spec' }, { agent: child })
    assert.ok(got.text.length > 100)
  } finally {
    workspace.cleanup()
  }
})

test('任何 /manager 调用都武装本会话：doctor 与错误输入也算', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands } = install(workspace.dir)

    for (const [index, rawInput] of ['doctor', 'bogus-keyword', 'approve'].entries()) {
      const agent = { id: `arm-on-${index}` }
      const result = await commands[0].handler({ rawInput, agent })

      assert.match(result.text, /本会话已武装/, `「${rawInput}」也要武装本会话`)
      // 不抛错就说明放行了：闸门在这些调用之后真的打开。
      const flow = await toolOf(tools, 'manager_flow_skill').execute({ name: 'to-spec' }, { agent })
      assert.ok(flow.text.length > 100)
    }
  } finally {
    workspace.cleanup()
  }
})

test('未武装的拒绝文案带出这个工作区里已有的项目名', async () => {
  const workspace = emptyWorkspace()
  try {
    const { tools, commands } = install(workspace.dir)
    const creator = { id: 'creator' }

    await commands[0].handler({ rawInput: 'status', agent: creator })
    await toolOf(tools, 'manager_start').execute(DEMO, { agent: creator })

    await assert.rejects(
      () => toolOf(tools, 'manager_start').execute({}, { agent: { id: 'stranger' } }),
      /这个工作区已有项目：demo/,
    )
  } finally {
    workspace.cleanup()
  }
})

test('换一次加载（相当于 DSH 重启）后，同一个会话 id 也要重新跑 /manager', async () => {
  const workspace = emptyWorkspace()
  try {
    const agent = { id: 'same-session-id' }

    const first = install(workspace.dir)
    await first.commands[0].handler({ rawInput: 'status', agent })
    const armed = await toolOf(first.tools, 'manager_flow_skill').execute({ name: 'to-spec' }, { agent })
    assert.ok(armed.text.length > 100)

    // 武装表只在插件进程内：重新加载后是新的表，之前的授权不算数。
    const second = install(workspace.dir)
    await assert.rejects(
      () => toolOf(second.tools, 'manager_flow_skill').execute({ name: 'to-spec' }, { agent }),
      /先在本会话运行 \/manager/,
    )
  } finally {
    workspace.cleanup()
  }
})

test('/manager 没有项目时照旧把流程排进会话，排进去的是 manager_flow_skill 的新流程', async () => {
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

    const result = await commands[0].handler({ rawInput: 'status', agent: { id: 'nudge' } })

    assert.equal(nudged.length, 1, 'nudge 要保留：这是对 /manager 这次输入的回应')
    const text = nudged[0].content.map((item) => item.text).join('\n')
    assert.match(text, /manager_flow_skill/)
    assert.match(text, /wayfinder/)
    assert.match(result.text, /本会话已武装/)
    assert.match(result.text, /还没有项目/)
  } finally {
    workspace.cleanup()
  }
})

test('doctor 报告本会话的武装状态：跑过 /manager 报已武装，未武装的会话报未武装', async () => {
  const workspace = emptyWorkspace()
  try {
    const { commands } = install(workspace.dir)
    const agent = { id: 'doctor-session' }

    const result = await commands[0].handler({ rawInput: 'doctor', agent })
    assert.match(result.text, /会话武装：本会话已武装/)

    // 直接问一个没武装过的会话（面板与自检也走这条路）：如实报未武装。
    const report = await doctorReport(
      {
        workingDirectory: { ensure: async () => workspace.dir },
        get: () => undefined,
      },
      { id: 'nobody' },
      { snapshotMode: 'part', evidenceTypes: ['test'], arming: createSessionArming() },
    )
    assert.match(report, /会话武装：本会话未武装/)
  } finally {
    workspace.cleanup()
  }
})

test('面板与侧栏圆点不受武装限制：没跑过 /manager 也读得到', async () => {
  const workspace = emptyWorkspace()
  try {
    const { routes } = install(workspace.dir)

    const projects = routes.find((route) => route.path === `${PANEL_PREFIX}/projects`)
    assert.ok(projects, '面板的项目列表路由要注册上')

    const listed = await projects.resource(
      new Request(
        `http://local${PANEL_PREFIX}/projects?workspace=${encodeURIComponent(workspace.dir)}`,
      ),
    )
    assert.equal(listed.status, 200)

    // 侧栏圆点问的是「哪些工作区有东西在等」，同样不走武装。
    const awaiting = routes.find((route) => route.path === `${PANEL_PREFIX}/awaiting`)
    assert.ok(awaiting, '侧栏提示点的路由要注册上')
    const response = await awaiting.resource(new Request(`http://local${PANEL_PREFIX}/awaiting`))
    assert.equal(response.status, 200)
  } finally {
    workspace.cleanup()
  }
})

test('createSessionArming：按会话独立、重复武装保留第一次时间、没有 id 不算武装', () => {
  const arming = createSessionArming()

  assert.equal(arming.isArmed({ id: 'a' }), false)
  const at = arming.arm({ id: 'a' })
  assert.equal(typeof at, 'string')
  assert.equal(arming.isArmed({ id: 'a' }), true)

  // 另一个会话要自己授权。
  assert.equal(arming.isArmed({ id: 'b' }), false)
  assert.equal(arming.armedAt({ id: 'b' }), null)

  // 武装是永久的：再跑一次 /manager 不重置时间。
  assert.equal(arming.arm({ id: 'a' }), at)

  // 拿不到会话 id 就不算会话：return null、不算武装，也不放行。
  assert.equal(arming.arm({}), null)
  assert.equal(arming.isArmed({}), false)
  assert.equal(arming.isArmed(undefined), false)
})
