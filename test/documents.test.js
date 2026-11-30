import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  checkAcceptance,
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
    { text: '能看见', check: { kind: 'command', command: 'ls', expectExit: 0 } },
    { text: '产物在', check: { kind: 'artifact', path: 'out/a.txt' } },
    { text: '眼睛看', check: { kind: 'judgement' } },
  ])

  const text = renderAcceptance(items)
  const back = parseAcceptance(text)

  // 逐字段比：只比 kind 的话，命令、退出码、路径这些丢了也照样绿。
  assert.deepEqual(back.map((item) => [item.id, item.text]), items.map((item) => [item.id, item.text]))
  assert.equal(back[0].check.kind, 'command')
  assert.equal(back[0].check.command, 'ls')
  assert.equal(back[0].check.expectExit, 0)
  assert.equal(back[1].check.kind, 'artifact')
  assert.equal(back[1].check.path, 'out/a.txt')
  assert.equal(back[2].check.kind, 'judgement')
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

  const ok = normalizeAcceptance([{ text: '一条', check: { kind: 'judgement' } }])
  assert.equal(checkAcceptance(ok), '')
})
