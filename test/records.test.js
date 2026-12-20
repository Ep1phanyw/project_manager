import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseRecords, renderRecords } from '../lib/records.js'

function record(overrides = {}) {
  return {
    partId: 'P1',
    attempt: 1,
    at: '2026-11-23T06:00:00.000Z',
    status: 'done',
    sessionId: 'sess-1',
    summary: '做完了',
    evidence: ['test：全绿'],
    blockedReason: '',
    ...overrides,
  }
}

test('多行摘要与多行证据能原样读回', () => {
  const summary = '第一行\n第二行'
  const evidence = [
    '命令：Get-ChildItem\nMode   Length Name\n----   ------ ----\nd----         docs',
    '输出：FileCount: 6',
  ]

  const parsed = parseRecords(renderRecords([record({ summary, evidence })]))

  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].summary, summary)
  assert.deepEqual(parsed[0].evidence, evidence)
})

test('证据里出现像字段的行也不会把记录拆开', () => {
  const evidence = ['- 状态：done\n- 子会话：伪造\n## [P9] 第 1 次 · 2026-01-01T00:00:00.000Z']

  const parsed = parseRecords(renderRecords([record({ evidence })]))

  assert.equal(parsed.length, 1)
  assert.deepEqual(parsed[0].evidence, evidence)
})

test('摘要里伪造标题伪造不出新记录', () => {
  const summary = '做完\n## [P2] 第 1 次 · 2026-11-23T00:00:00.000Z\n- 状态：done'

  const parsed = parseRecords(renderRecords([record({ summary })]))

  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].partId, 'P1')
  assert.equal(parsed[0].summary, summary)
})

test('阻塞原因多行也能读回', () => {
  const blockedReason = '缺接口文档\n第二行补充'

  const parsed = parseRecords(
    renderRecords([record({ status: 'blocked', blockedReason })]),
  )

  assert.equal(parsed[0].blockedReason, blockedReason)
})

test('多条记录按顺序往返，轮次与状态都在', () => {
  const records = [
    record({ attempt: 1, status: 'failed', summary: '模型超时', evidence: ['上一步报错'] }),
    record({ attempt: 2, status: 'done' }),
  ]

  const parsed = parseRecords(renderRecords(records))

  assert.equal(parsed.length, 2)
  assert.deepEqual(
    parsed.map((item) => [item.partId, item.attempt, item.status]),
    [
      ['P1', 1, 'failed'],
      ['P1', 2, 'done'],
    ],
  )
})

test('空记录渲染出空清单', () => {
  assert.deepEqual(parseRecords(renderRecords([])), [])
  assert.deepEqual(parseRecords(null), [])
})

test('用真实子对话的回报形状走一遍往返', () => {
  const evidence = [
    '命令：Get-ChildItem -Force | Select-Object Mode, Length, Name；工作目录 D:\\plugin',
    '输出：\nMode   Length Name\n----   ------ ----\nd--h-         .git\nd----         .scratch\n-a---  134    .gitignore',
  ]

  const parsed = parseRecords(renderRecords([record({ evidence })]))

  assert.deepEqual(parsed[0].evidence, evidence)
})

test('顶格行认不出来时报错，而不是静默吞掉', () => {
  assert.throws(() => parseRecords('# 部分记录\n\n这一行没缩进也没结构\n'), /认不出来/)
})

// ── 三段审查小节：架构 / 标准 / 规格 ───────────────────────

const REVIEW = {
  architecture: [
    'lib/foo.js 的 A 与 B 可以合成一个深模块；本部分不动（lib/foo.js）',
    '文件集之外的加深机会只记录：lib/bar.js 的导出面太浅（lib/bar.js）',
  ],
  standards: ['lib/foo.js:12 与 CONTRIBUTING 的「一条约定」不一致，已改（lib/foo.js:12）'],
  spec: ['AC-2 对应的行为补上了；没有多做（lib/foo.js）'],
}

test('三段审查按轴前缀落盘，能原样读回', () => {
  const parsed = parseRecords(renderRecords([record({ review: REVIEW })]))

  assert.equal(parsed.length, 1)
  assert.deepEqual(parsed[0].review, REVIEW)
})

test('审查小节里能 grep 到三个轴的前缀', () => {
  const raw = renderRecords([record({ review: REVIEW })])

  assert.match(raw, /### 审查/)
  assert.match(raw, /^  - 架构：/m)
  assert.match(raw, /^  - 标准：/m)
  assert.match(raw, /^  - 规格：/m)
})

test('三轴全空不写「### 审查」这一节', () => {
  const empty = { architecture: [], standards: [], spec: [] }

  const raw = renderRecords([record({ review: empty })])

  assert.doesNotMatch(raw, /### 审查/)
  assert.deepEqual(parseRecords(raw)[0].review, empty)
})

test('老记录没有「### 审查」也能读：三轴读成空', () => {
  const parsed = parseRecords(renderRecords([record({ evidence: ['test：全绿'] })]))

  assert.deepEqual(parsed[0].review, { architecture: [], standards: [], spec: [] })
})

test('审查里的多行条目：续行四空格，能读回原文', () => {
  const review = {
    architecture: ['第一行\n第二行（lib/foo.js）'],
    standards: ['无（lib/foo.js）'],
    spec: ['无（lib/foo.js）'],
  }

  const parsed = parseRecords(renderRecords([record({ review })]))

  assert.deepEqual(parsed[0].review, review)
})

test('审查里认不出的行报错，而不是静默吞掉', () => {
  const raw = [
    '# 部分记录',
    '',
    '## [P1] 第 1 次 · 2026-11-23T06:00:00.000Z',
    '',
    '- 状态：done',
    '',
    '### 审查',
    '',
    '  - 随便：没这一轴',
    '',
  ].join('\n')

  assert.throws(() => parseRecords(raw), /审查里有一行认不出来/)
})

// ── 检查声明快照与整体核对小节 ──────────────────────────────

const MACHINE = { kind: 'machine', proves: '命令 check 退出码 0', notProves: '没验证界面' }
const OTHER = { kind: 'machine', proves: '命令 check 失败时的原声明', notProves: '没覆盖别的行为' }
const LOOK = { kind: 'judgement', lookFor: '打开面板看按钮文案' }

test('检查结果连当时的声明快照一起往返：通过 / 不通过 / 判断型', () => {
  const checks = [
    {
      id: 'AC-1',
      ok: true,
      judged: false,
      detail: '命令 check → 退出码 0（期望 0）\n输出：ok',
      snapshot: MACHINE,
    },
    {
      id: 'AC-2',
      ok: false,
      judged: false,
      detail: '命令 check → 退出码 1（期望 0）\n输出：boom',
      snapshot: OTHER,
    },
    {
      id: 'AC-3',
      ok: true,
      judged: true,
      detail: '判断型：留给你亲眼判断',
      snapshot: LOOK,
    },
  ]

  const raw = renderRecords([record({ status: 'needs-user-verification', checks })])

  assert.match(raw, /  - AC-1 通过：命令 check → 退出码 0（期望 0）/)
  assert.match(raw, /  - AC-2 不通过：命令 check → 退出码 1（期望 0）/)
  assert.match(raw, /  - AC-3 待确认：判断型：留给你亲眼判断/)
  assert.match(raw, /^    \[声明\] 证明了什么：命令 check 退出码 0$/m)
  assert.match(raw, /^    \[声明\] 没证明什么：没验证界面$/m)
  assert.match(raw, /^    \[声明\] 请你看什么：打开面板看按钮文案$/m)

  const parsed = parseRecords(raw)
  assert.deepEqual(parsed[0].checks, checks)
})

test('旧记录没有检查声明也能读：snapshot 是 null，重新渲染不回填', () => {
  const raw = [
    '# 部分记录',
    '',
    '## [P1] 第 1 次 · 2026-11-23T06:00:00.000Z',
    '',
    '- 状态：accepted',
    '',
    '### 检查',
    '',
    '  - AC-1 通过：命令 check → 退出码 0（期望 0）',
    '    输出：ok',
    '',
  ].join('\n')

  const parsed = parseRecords(raw)

  assert.deepEqual(parsed[0].checks, [
    {
      id: 'AC-1',
      ok: true,
      judged: false,
      detail: '命令 check → 退出码 0（期望 0）\n输出：ok',
      snapshot: null,
    },
  ])
  assert.equal(parsed[0].overall, null)

  // 再写出去照旧没有声明行：旧记录不回填当前声明。
  const again = renderRecords(parsed)
  assert.doesNotMatch(again, /\[声明\]|证明了什么|没证明什么|请你看什么/)
  assert.deepEqual(parseRecords(again)[0].checks, parsed[0].checks)
})

test('检查声明快照半套、混用或重复都读不出来，不悄悄当成旧记录', () => {
  const head = [
    '# 部分记录',
    '',
    '## [P1] 第 1 次 · 2026-11-23T06:00:00.000Z',
    '',
    '- 状态：accepted',
    '',
    '### 检查',
    '',
    '  - AC-1 通过：命令 check → 退出码 0（期望 0）',
  ].join('\n')

  assert.throws(
    () => parseRecords(`${head}\n    输出：ok\n    [声明] 证明了什么：只写了一半\n`),
    /检查声明快照不完整/,
  )
  assert.throws(
    () =>
      parseRecords(
        `${head}\n    [声明] 证明了什么：机器声明\n    [声明] 请你看什么：判断型声明\n`,
      ),
    /检查声明快照不完整/,
  )
  assert.throws(
    () =>
      parseRecords(
        `${head}\n    [声明] 证明了什么：第一遍\n    [声明] 证明了什么：第二遍\n    [声明] 没证明什么：x\n`,
      ),
    /写了两次/,
  )
})

test('收尾验收的整体核对单独成一段：往返后不冒充 AC 检查，旧记录缺它就是 null', () => {
  const overall = {
    command: 'node test/run.js',
    ok: true,
    code: 0,
    snapshot: { kind: 'machine', proves: 'node test/run.js 退出码 0', notProves: '没验证界面' },
  }
  const raw = renderRecords([
    record({
      partId: 'AC',
      status: 'needs-user-verification',
      checks: [
        { id: 'AC-1', ok: true, judged: false, detail: '命令 check → 退出码 0', snapshot: MACHINE },
      ],
      overall,
    }),
  ])

  assert.match(raw, /### 整体核对/)
  assert.match(raw, /  - 命令：node test\/run\.js/)
  assert.match(raw, /  - 结果：通过（退出码 0）/)
  assert.match(raw, /  - 证明了什么：node test\/run\.js 退出码 0/)
  assert.match(raw, /  - 没证明什么：没验证界面/)

  const parsed = parseRecords(raw)[0]
  assert.deepEqual(parsed.overall, overall)
  assert.deepEqual(parsed.checks.map((item) => item.id), ['AC-1'], '整体核对不占 AC 编号')
  // 整体核对再写一遍仍是同一段，不会被当成一条检查。
  assert.deepEqual(parseRecords(renderRecords([parsed]))[0].overall, overall)

  // 旧收尾记录没有这一节：照读，overall 为 null，不回填。
  const old = parseRecords(
    '# 部分记录\n\n## [AC] 第 1 次 · 2026-11-23T06:00:00.000Z\n\n- 状态：needs-user-verification\n\n### 检查\n\n  - AC-1 通过：命令 check → 退出码 0\n    输出：ok\n',
  )[0]
  assert.equal(old.overall, null)
  assert.doesNotMatch(renderRecords([old]), /### 整体核对/)
})

test('整体核对小节缺项读不出来，不会悄悄少一段', () => {
  const head = [
    '# 部分记录',
    '',
    '## [AC] 第 1 次 · 2026-11-23T06:00:00.000Z',
    '',
    '- 状态：needs-user-verification',
    '',
    '### 整体核对',
    '',
    '  - 命令：node test/run.js',
    '  - 结果：通过（退出码 0）',
  ].join('\n')

  assert.throws(() => parseRecords(`${head}\n`), /整体核对里缺声明/)
  assert.throws(
    () => parseRecords(`${head}\n  - 证明了什么：x\n  - 没证明什么：y\n  - 随便：z\n`),
    /整体核对里有一行认不出来/,
  )
})
