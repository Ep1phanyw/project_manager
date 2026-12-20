import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  acceptanceFingerprint,
  checkAcceptance,
  checkFingerprint,
  claimsMissing,
  claimsOf,
  missingClaimsProblem,
  normalizeAcceptance,
  parseAcceptance,
  parsePlan,
  renderAcceptance,
  renderPlan,
} from '../lib/documents.js'
import { normalizeParts } from '../lib/plan-rules.js'

/**
 * 编解码的往返：写出去的文件必须能原样读回来。
 *
 * 以前这些函数躲在状态机里，只能靠「建项目 → 提交计划 → 再读」间接测；
 * 现在能直接喂文本。
 */

test('计划：写出去再读回来是同一份', () => {
  const parts = normalizeParts([
    {
      title: '甲',
      files: ['src/a.js', './src/b.js'],
      evidence: 'test',
      covers: ['AC-1', 'AC-2'],
      dependsOn: ['P2'],
      origin: '01-do-login',
    },
    { title: '乙', files: ['src'], evidence: 'build', covers: ['AC-2'] },
  ])

  const text = renderPlan(parts)

  // 读回时跳过来源校验：本文档只测格式，不测来源是否存在。
  assert.deepEqual(parsePlan(text, ['test', 'build'], [], { validate: false }), parts)
})

test('计划里认不出的行要炸，而不是悄悄丢掉', () => {
  assert.throws(() => parsePlan('# 计划\n\n这一行谁都不认识\n', ['test'], [], { validate: false }), /认不出来/)
})

test('验收标准：写出去再读回来，检查字段一个不少', () => {
  const items = normalizeAcceptance([
    {
      text: '能看见',
      check: {
        kind: 'command',
        command: 'ls',
        expectExit: 0,
        proves: 'ls 跑完且退出码为 0',
        notProves: '没有列出之外的行为被验证',
      },
    },
    {
      text: '产物在',
      check: {
        kind: 'artifact',
        path: 'out/a.txt',
        proves: 'out/a.txt 存在',
        notProves: '没有检查产物内容',
      },
    },
    { text: '眼睛看', check: { kind: 'judgement', lookFor: '用户亲眼确认界面' } },
  ])

  const text = renderAcceptance(items)
  const back = parseAcceptance(text)

  // 逐字段比：只比 kind 的话，命令、退出码、路径这些丢了也照样绿。
  assert.deepEqual(back.map((item) => [item.id, item.text]), items.map((item) => [item.id, item.text]))
  assert.equal(back[0].check.kind, 'command')
  assert.equal(back[0].check.command, 'ls')
  assert.equal(back[0].check.expectExit, 0)
  assert.equal(back[0].check.proves, 'ls 跑完且退出码为 0')
  assert.equal(back[0].check.notProves, '没有列出之外的行为被验证')
  assert.equal(back[1].check.kind, 'artifact')
  assert.equal(back[1].check.path, 'out/a.txt')
  assert.equal(back[1].check.proves, 'out/a.txt 存在')
  assert.equal(back[1].check.notProves, '没有检查产物内容')
  assert.equal(back[2].check.kind, 'judgement')
  assert.equal(back[2].check.lookFor, '用户亲眼确认界面')
  assert.equal(back[2].check.proves, undefined)
  // 再写一次应该一模一样：往返是稳定的。
  assert.equal(renderAcceptance(back), text)
})

test('验收标准的规则：检查必须说清楚怎么核对', () => {
  const unknownKind = normalizeAcceptance([{ text: '一条', check: { kind: 'nope' } }])
  assert.equal(
    checkAcceptance(unknownKind),
    '验收标准 AC-1「一条」 的检查类型「nope」不认识；只接受 command / artifact / judgement',
  )

  const noCommand = normalizeAcceptance([{ text: '一条', check: { kind: 'command' } }])
  assert.match(checkAcceptance(noCommand), /命令/)

  const blankText = normalizeAcceptance([{ text: '   ', check: { kind: 'judgement' } }])
  assert.match(checkAcceptance(blankText), /正文|缺少/)

  const ok = normalizeAcceptance([
    { text: '一条', check: { kind: 'judgement', lookFor: '用户亲眼看' } },
  ])
  assert.equal(checkAcceptance(ok), '')
})

// ── 检查声明：文件形状、旧文件兼容与指纹 ─────────────────────

test('声明的固定写法：与其它字段交错也能读，写回时固定排在执行字段之后', () => {
  const source = [
    '# 验收标准',
    '',
    '## [AC-1] 测试全绿',
    '',
    '- 检查：命令 node --test',
    '- 证明了什么：node --test 退出码为 0',
    '- 期望退出码：0',
    '- 没证明什么：没有验证浏览器里的交互',
    '- 允许空输出：是',
    '',
  ].join('\n')

  const [item] = parseAcceptance(source)
  assert.equal(item.check.proves, 'node --test 退出码为 0')
  assert.equal(item.check.notProves, '没有验证浏览器里的交互')

  const written = renderAcceptance([item])
  const order = written.split('\n').filter((line) => line.startsWith('- '))
  assert.deepEqual(order, [
    '- 检查：命令 node --test',
    '- 期望退出码：0',
    '- 允许空输出：是',
    '- 证明了什么：node --test 退出码为 0',
    '- 没证明什么：没有验证浏览器里的交互',
  ])
})

test('只写一半、重复、写错类型或写在检查行之前：整份文件读不出来并点名', () => {
  const half = [
    '# 验收标准',
    '',
    '## [AC-1] 测试全绿',
    '',
    '- 检查：命令 node --test',
    '- 期望退出码：0',
    '- 允许空输出：是',
    '- 证明了什么：只写了一半',
  ].join('\n')
  assert.throws(() => parseAcceptance(half), /AC-1.*没证明什么/)

  const duplicate = [
    '# 验收标准',
    '',
    '## [AC-1] 测试全绿',
    '',
    '- 检查：命令 node --test',
    '- 期望退出码：0',
    '- 允许空输出：是',
    '- 证明了什么：第一句',
    '- 证明了什么：第二句',
    '- 没证明什么：没有别的',
  ].join('\n')
  assert.throws(() => parseAcceptance(duplicate), /重复/)

  const beforeCheck = [
    '# 验收标准',
    '',
    '## [AC-1] 测试全绿',
    '',
    '- 证明了什么：写在检查之前',
    '- 检查：命令 node --test',
  ].join('\n')
  assert.throws(() => parseAcceptance(beforeCheck), /检查：/)

  const wrongKind = [
    '# 验收标准',
    '',
    '## [AC-1] 界面好看',
    '',
    '- 检查：判断型',
    '- 证明了什么：判断型不接受这项',
  ].join('\n')
  assert.throws(() => parseAcceptance(wrongKind), /判断型.*证明了什么|证明了什么.*判断型/)

  const lookForOnMachine = [
    '# 验收标准',
    '',
    '## [AC-1] 测试全绿',
    '',
    '- 检查：命令 node --test',
    '- 期望退出码：0',
    '- 允许空输出：是',
    '- 证明了什么：p',
    '- 没证明什么：n',
    '- 请你看什么：不该出现',
  ].join('\n')
  assert.throws(() => parseAcceptance(lookForOnMachine), /请你看什么/)
})

test('旧格式 2 文件一条声明都没写：仍可读、标成旧检查、不写回也不补默认声明', () => {
  const source = [
    '# 验收标准',
    '',
    '## [AC-1] 测试全绿',
    '',
    '- 检查：命令 node --test',
    '- 期望退出码：0',
    '- 允许空输出：是',
    '',
    '## [AC-2] 界面好看',
    '',
    '- 检查：判断型',
    '',
  ].join('\n')

  const items = parseAcceptance(source)
  assert.equal(items.length, 2)
  assert.equal(claimsMissing(items[0].check), true)
  assert.equal(claimsMissing(items[1].check), true)
  assert.deepEqual(
    claimsOf(items[0].check).map((row) => [row.label, row.text, row.missing]),
    [
      ['证明了什么', '未声明证明范围（旧检查）', true],
      ['没证明什么', '未声明证明范围（旧检查）', true],
    ],
  )
  assert.deepEqual(
    claimsOf(items[1].check).map((row) => [row.label, row.text, row.missing]),
    [['请你看什么', '未写明请你看什么（旧检查）', true]],
  )

  const written = renderAcceptance(items)
  assert.doesNotMatch(written, /证明了什么|没证明什么|请你看什么/)
  assert.equal(parseAcceptance(written)[0].check.proves, undefined, '不补默认声明')
})

test('缺声明点名：按标准与字段逐条列出', () => {
  const items = [
    { id: 'AC-1', text: '甲', check: { kind: 'command', command: 'c', expectExit: 0, allowEmptyOutput: true } },
    { id: 'AC-2', text: '乙', check: { kind: 'judgement' } },
  ]
  const problem = missingClaimsProblem(items)
  assert.match(problem, /AC-1「甲」/)
  assert.match(problem, /证明了什么/)
  assert.match(problem, /没证明什么/)
  assert.match(problem, /AC-2「乙」/)
  assert.match(problem, /请你看什么/)
  assert.equal(missingClaimsProblem(normalizeAcceptance([
    { id: 'AC-1', text: '甲', check: { kind: 'judgement', lookFor: '看' } },
  ])), '')
})

test('检查指纹：旧的无声明检查与 0.8.1 基准一致，声明原文也算进指纹', () => {
  // 这四个值是 0.8.1 的 checkFingerprint 算出来的：升级插件不能把旧批准判成「检查变了」。
  assert.equal(
    checkFingerprint({ kind: 'command', command: 'node --test', expectExit: 0, output: '', allowEmptyOutput: true }),
    'bc773334d96899d1',
  )
  assert.equal(checkFingerprint({ kind: 'artifact', path: 'dist/app.js', match: '' }), '2393a004cde43171')
  assert.equal(checkFingerprint({ kind: 'judgement' }), 'c636f9928cb9e561')
  assert.equal(
    checkFingerprint({ kind: 'command', command: 'check', expectExit: 0, output: 'ok', allowEmptyOutput: false }),
    '5c72a611cafd8792',
  )

  const base = { kind: 'command', command: 'node --test', expectExit: 0, output: '', allowEmptyOutput: true }
  const withClaims = { ...base, proves: 'p', notProves: 'n' }
  assert.notEqual(checkFingerprint(withClaims), checkFingerprint(base))
  assert.notEqual(
    checkFingerprint({ ...withClaims, proves: 'p2' }),
    checkFingerprint(withClaims),
    '只改证明了什么也要变',
  )
  assert.notEqual(
    checkFingerprint({ ...withClaims, notProves: 'n2' }),
    checkFingerprint(withClaims),
    '只改没证明什么也要变',
  )
  assert.notEqual(
    checkFingerprint({ kind: 'judgement', lookFor: '看 A' }),
    checkFingerprint({ kind: 'judgement', lookFor: '看 B' }),
    '改请你看什么也要变',
  )
  assert.notEqual(
    checkFingerprint({ kind: 'judgement', lookFor: '看 A' }),
    checkFingerprint({ kind: 'judgement' }),
  )
  const artifact = {
    kind: 'artifact',
    path: 'dist/app.js',
    match: '',
    proves: 'dist/app.js 存在',
    notProves: '没验证运行行为',
  }
  assert.notEqual(checkFingerprint({ ...artifact, proves: '换了' }), checkFingerprint(artifact))
  assert.notEqual(checkFingerprint({ ...artifact, notProves: '换了' }), checkFingerprint(artifact))

  // 验收标准的内容指纹只覆盖编号 + 正文：改声明不引起整份计划重批。
  const before = [{ id: 'AC-1', text: '甲', check: { kind: 'judgement' } }]
  const after = [{ id: 'AC-1', text: '甲', check: { kind: 'judgement', lookFor: '看 A' } }]
  assert.equal(acceptanceFingerprint(before), acceptanceFingerprint(after))
})
