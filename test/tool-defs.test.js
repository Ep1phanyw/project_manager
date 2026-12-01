import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BLOCK_CONDITION_VALUES, CONDITION_LABELS, REPORT_STATUSES, checkReport } from '../lib/report-rules.js'
import { RECORD_STATUS } from '../lib/records.js'
import { FLOW } from '../lib/skills.js'
import { registerTools } from '../lib/tool-defs.js'

/**
 * 工具 schema 是模型看到的**契约**：字段漏了，模型就写不进那个参数
 * （「来源」字段曾经就从 schema 里漏过，功能对外不可用却没人发现）。
 * 所以这里按契约逐条核对，而不是只数个数。
 */


function registered(overrides = {}) {
  const list = []
  const ctx = {
    effect: (fn) => fn(),
    tools: { register: (definition) => list.push(definition) },
  }
  registerTools({
    ctx,
    stateFor: () => ({}),
    deps: {
      commandName: 'manager',
      evidenceTypes: ['test', 'build'],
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
