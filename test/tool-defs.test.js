import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BLOCK_CONDITION_VALUES, CONDITION_LABELS, REPORT_STATUSES, checkReport } from '../lib/report-rules.js'
import { RECORD_STATUS } from '../lib/records.js'
import { FLOW } from '../lib/skills.js'
import { registerTools, unarmedText } from '../lib/tool-defs.js'

/**
 * 工具 schema 是模型看到的**契约**：字段漏了，模型就写不进那个参数
 * （「来源」字段曾经就从 schema 里漏过，功能对外不可用却没人发现）。
 * 所以这里按契约逐条核对，而不是只数个数。
 */


function registered({ stateFor = () => ({}), ...overrides } = {}) {
  const list = []
  const ctx = {
    effect: (fn) => fn(),
    tools: { register: (definition) => list.push(definition) },
  }
  registerTools({
    ctx,
    stateFor,
    deps: {
      commandName: 'manager',
      evidenceTypes: ['test', 'build'],
      // 默认按「已武装」注册：这一组用例看的是 schema 与工具本身的契约。
      arming: { isArmed: () => true },
      listProjects: async () => [],
      ...overrides,
    },
  })
  return list
}

test('七个工具都注册了，名字与顺序稳定', () => {
  const list = registered()

  assert.deepEqual(
    list.map((item) => item.name),
    [
      'manager_start',
      'manager_plan',
      'manager_run',
      'manager_verify',
      'manager_block',
      'manager_accept',
      'manager_flow_skill',
    ],
  )
})

test('每份 schema 都是严格对象：描述非空、不许额外字段，必填项都真实存在', () => {
  for (const definition of registered()) {
    const { parameters } = definition
    assert.ok(definition.description.length > 10, `${definition.name} 要有像样的描述`)
    assert.equal(parameters.type, 'object', `${definition.name} 的顶层要是 object`)
    assert.equal(
      parameters.additionalProperties,
      false,
      `${definition.name} 必须禁掉额外字段，否则模型塞什么进来都算合规`,
    )
    // 必填项必须是 properties 里真有的字段；没有必填项时可以不写 required。
    for (const key of parameters.required ?? []) {
      assert.ok(parameters.properties[key], `${definition.name} 的必填项「${key}」不在 properties 里`)
    }
    assert.equal(typeof definition.execute, 'function')
  }
})

test('计划的部分里必须有 origin —— 漏了它，「来源」这个功能对外就是不可用的', () => {
  const plan = registered().find((item) => item.name === 'manager_plan')
  const part = plan.parameters.properties.parts.items

  assert.ok(part.properties.origin, '部分要接受 origin')
  assert.match(part.properties.origin.description, /issues/)
  assert.deepEqual(part.required, ['title', 'files', 'evidence', 'covers'])
  assert.equal(part.additionalProperties, false)
})

test('验收标准的检查只有三种：命令、产物、判断型', () => {
  const start = registered().find((item) => item.name === 'manager_start')
  const check = start.parameters.properties.acceptance.items.properties.check

  assert.deepEqual(check.properties.kind.enum, ['command', 'artifact', 'judgement'])
  assert.deepEqual(check.required, ['kind'])
})

test('manager_start 的检查 schema 写明三项声明，描述教起草也教先给用户看', () => {
  const start = registered().find((item) => item.name === 'manager_start')
  const check = start.parameters.properties.acceptance.items.properties.check

  for (const [key, label] of [
    ['proves', '证明了什么'],
    ['notProves', '没证明什么'],
    ['lookFor', '请你看什么'],
  ]) {
    assert.equal(check.properties[key].type, 'string', `检查 schema 要有 ${key}`)
    assert.match(check.properties[key].description, new RegExp(label), `${key} 要说清中文名`)
  }
  assert.match(check.properties.proves.description, /可复核|观察到的事实|实际能观察/)
  assert.match(check.properties.notProves.description, /覆盖不到|没证明/)
  assert.match(check.properties.lookFor.description, /判断|亲眼看|看什么/)

  // 描述与示例教「从实际事实起草 + 不能覆盖的范围」，并提示先摊给用户看。
  assert.match(start.description, /证明了什么/)
  assert.match(start.description, /没证明什么/)
  assert.match(start.description, /请你看什么/)
  assert.match(start.description, /先摊给用户看|先给用户看|给用户看/)
  assert.match(start.description, /不评.*语义|不评.*好坏|不评分/)
  assert.match(start.description, /不会替你补写|不替你补写/)
  // 仍然保留先问后用的约定。
  assert.match(start.description, /ask_user_question/)
})

test('manager_plan 提交后把每条检查与声明摊给主对话，等用户批准', async () => {
  const state = {
    submitPlan: () => ({ ok: true, count: 1 }),
    status: () => ({
      ok: true,
      project: {
        acceptance: [
          {
            id: 'AC-1',
            text: '能登录',
            check: {
              kind: 'command',
              command: 'node test',
              expectExit: 0,
              allowEmptyOutput: true,
              proves: 'node test 退出码为 0',
              notProves: '没验证浏览器里的界面',
            },
          },
        ],
      },
    }),
  }
  const plan = registered({ stateFor: () => state }).find((item) => item.name === 'manager_plan')

  const result = await plan.execute(
    { parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] },
    { agent: { id: 'armed-session' } },
  )

  assert.match(result.text, /计划已记录，共 1 个部分/)
  assert.match(result.text, /证明了什么：node test 退出码为 0/)
  assert.match(result.text, /没证明什么：没验证浏览器里的界面/)
  assert.match(result.text, /同意计划 = 同意每条检查及其声明/)
  assert.match(result.text, /等用户 \/manager approve/)
})

test('manager_start 的 verify 是带两项声明的命令检查对象：不收纯命令字符串', () => {
  const start = registered().find((item) => item.name === 'manager_start')
  const verify = start.parameters.properties.verify

  assert.equal(verify.type, 'object')
  assert.equal(verify.additionalProperties, false)
  assert.deepEqual(verify.required, ['command', 'proves', 'notProves'])
  assert.deepEqual(verify.properties.kind.enum, ['command'])
  assert.equal(verify.properties.command.type, 'string')
  for (const [key, label] of [
    ['proves', '证明了什么'],
    ['notProves', '没证明什么'],
  ]) {
    assert.equal(verify.properties[key].type, 'string', `整体核对 schema 要有 ${key}`)
    assert.match(verify.properties[key].description, new RegExp(label), `${key} 要说清中文名`)
  }
  assert.match(verify.description, /整体核对/)
  assert.match(verify.description, /不占 AC 编号/)
  assert.match(verify.description, /重新批准计划/)
  assert.match(verify.description, /不收纯命令字符串/)
  assert.match(start.description, /整体核对/)
  assert.match(start.description, /proves \+ notProves|proves.*notProves/)
})

test('manager_plan 提交后也把整体核对的命令与声明摊给主对话', async () => {
  const state = {
    submitPlan: () => ({ ok: true, count: 1 }),
    status: () => ({
      ok: true,
      project: {
        acceptance: [
          {
            id: 'AC-1',
            text: '能登录',
            check: {
              kind: 'command',
              command: 'check',
              expectExit: 0,
              allowEmptyOutput: true,
              proves: '命令 check 退出码为 0',
              notProves: '没验证浏览器里的界面',
            },
          },
        ],
        verify: {
          kind: 'command',
          command: 'node test/run.js',
          proves: 'node test/run.js 退出码 0 且输出 pass 12',
          notProves: '没验证真实 DSH 里的界面交互',
        },
      },
    }),
  }
  const plan = registered({ stateFor: () => state }).find((item) => item.name === 'manager_plan')

  const result = await plan.execute(
    { parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] },
    { agent: { id: 'armed-session' } },
  )

  assert.match(result.text, /整体核对/)
  assert.match(result.text, /检查：命令 node test\/run\.js/)
  assert.match(result.text, /证明了什么：node test\/run\.js 退出码 0 且输出 pass 12/)
  assert.match(result.text, /没证明什么：没验证真实 DSH 里的界面交互/)
  assert.match(result.text, /同意计划 = 同意每条检查及其声明/)
})

test('配置里的证据类型会进 schema，而不是写死四种', () => {
  const plan = registered({ evidenceTypes: ['test', 'review', 'screenshot'] }).find(
    (item) => item.name === 'manager_plan',
  )
  const evidence = plan.parameters.properties.parts.items.properties.evidence

  assert.deepEqual(evidence.enum, ['test', 'review', 'screenshot'])
})

test('阻塞情形与回报状态都从常量生成，schema 不会自己另写一份', () => {
  const block = registered().find((item) => item.name === 'manager_block')
  const condition = block.parameters.properties.condition

  assert.deepEqual(condition.enum, [...BLOCK_CONDITION_VALUES])
  assert.deepEqual(REPORT_STATUSES.length > 0, true)
})

test('schema 发出去的每个阻塞情形，校验真的收得下', () => {
  const block = registered().find((item) => item.name === 'manager_block')
  const advertised = block.parameters.properties.condition.enum

  // 模型只看得见 schema。以前这里发的是 BLOCK_CONDITIONS 的**键**（missingUserInput），
  // 而校验认的是**值**（missing-user-input）—— 照着 schema 填反而被判「没说清是哪一种」。
  const part = { id: 'P1', evidence: 'test' }
  const project = {
    records: [
      { partId: 'P1', status: RECORD_STATUS.returned, summary: '未通过：AC-1', checks: [] },
      { partId: 'P1', status: RECORD_STATUS.returned, summary: '未通过：AC-1', checks: [] },
    ],
  }

  for (const condition of advertised) {
    const report = {
      status: RECORD_STATUS.blocked,
      summary: '卡住了',
      evidence: ['test：node --test 失败'],
      blockedCondition: condition,
      blockedReason: '需要你确认一下验收标准',
    }

    assert.equal(checkReport(report, part, project), '', `schema 发了校验不认的值：${condition}`)
    assert.equal(typeof CONDITION_LABELS[condition], 'string', `这个值没有给人看的标签：${condition}`)
  }
})

test('流程技能工具只收随包分发的三个名字', () => {
  const flow = registered().find((item) => item.name === 'manager_flow_skill')

  assert.deepEqual(
    flow.parameters.properties.name.enum,
    FLOW.map((skill) => skill.name),
  )
})

/**
 * 会话武装：没跑过 /manager 的会话里，插件工具一律拒绝。
 *
 * 文案是模型看到的契约：说清先跑 /manager、点名工作区里已有的项目、说明面板不受限。
 */
test('未武装的拒绝文案：先跑 /manager、点名已有项目、面板不受限', () => {
  const withProjects = unarmedText('manager', ['demo', 'another'])
  assert.match(withProjects, /先在本会话运行 \/manager/)
  assert.match(withProjects, /这个工作区已有项目：demo、another/)
  assert.match(withProjects, /面板/)

  const empty = unarmedText('manager', [])
  assert.match(empty, /先在本会话运行 \/manager/)
  assert.match(empty, /这个工作区还没有项目/)
})

test('没跑过 /manager 的会话里，七个工具全被拒', async () => {
  const list = registered({
    arming: { isArmed: () => false },
    listProjects: async () => ['demo', 'another'],
  })
  const exec = { agent: { id: 'unarmed-session' } }

  assert.equal(list.length, 7)
  for (const definition of list) {
    await assert.rejects(
      () => definition.execute({}, exec),
      (error) => {
        assert.match(
          error.message,
          /先在本会话运行 \/manager/,
          `${definition.name} 被拒时要说清先跑 /manager`,
        )
        assert.match(
          error.message,
          /demo、another/,
          `${definition.name} 被拒时要点名工作区里已有的项目`,
        )
        return true
      },
    )
  }
})

test('没有会话 id 的调用一律按未武装处理：宁可拒绝，不要凭空放行', async () => {
  const list = registered({ arming: { isArmed: (agent) => Boolean(agent?.id) } })
  const flow = list.find((item) => item.name === 'manager_flow_skill')

  await assert.rejects(() => flow.execute({ name: 'wayfinder' }, { agent: {} }), /先在本会话运行/)
  await assert.rejects(() => flow.execute({ name: 'wayfinder' }, {}), /先在本会话运行/)
})

test('武装过的那一个会话照常能调工具：闸门只挡未武装的会话', async () => {
  const flow = registered().find((item) => item.name === 'manager_flow_skill')

  const result = await flow.execute({ name: 'wayfinder' }, { agent: { id: 'armed-session' } })

  assert.equal(result.ok, true)
  assert.ok(result.text.length > 100, '武装之后要真的拿得到技能正文')
})

test('工具结果开头带回「待通知」，只带一次', async () => {
  let pending = ['用户刚在面板里确认了部分 P1（项目 demo）：请继续']
  const list = registered({
    takePendingNotices: async () => {
      const taken = pending
      pending = []
      return taken
    },
  })
  const flow = list.find((item) => item.name === 'manager_flow_skill')

  const first = await flow.execute({ name: 'wayfinder' }, { agent: { id: 'armed-session' } })
  assert.ok(first.text.startsWith('这期间用户直接做了裁决'), '待通知要放在结果开头')
  assert.match(first.text, /待通知/)
  assert.match(first.text, /用户刚在面板里确认了部分 P1/)

  // 已经被这次调用取走、并清掉了：下一次不再重复带回。
  const second = await flow.execute({ name: 'wayfinder' }, { agent: { id: 'armed-session' } })
  assert.doesNotMatch(second.text, /待通知/)
  assert.ok(second.text.length > 100, '不带待通知时正文照旧')
})

test('少接会话武装就拒绝注册工具 —— 否则「没跑 /manager 也能用」会悄悄回来', () => {
  const ctx = { effect: (fn) => fn(), tools: { register: () => {} } }

  assert.throws(
    () =>
      registerTools({
        ctx,
        stateFor: () => ({}),
        deps: { commandName: 'manager', evidenceTypes: ['test'] },
      }),
    /会话武装/,
  )
})
