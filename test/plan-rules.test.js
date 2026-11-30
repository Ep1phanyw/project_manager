import { test } from 'node:test'
import assert from 'node:assert/strict'

import { EVIDENCE_TYPES, normalizeParts, pathsOverlap, validatePlan } from '../lib/plan-rules.js'
import { normalizePath } from '../lib/text.js'

/**
 * 计划的规则现在能直接喂数据测 —— 不必先建一个项目、再提交计划。
 * 这就是把它从状态机里搬出来的好处。
 */

const ACCEPTANCE = [{ id: 'AC-1', text: '能看见' }]

/** 造一份合法计划，按需覆盖某一部分。 */
function plan(...parts) {
  return normalizeParts(
    parts.length > 0
      ? parts
      : [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }],
  )
}

function check(parts, extra = {}) {
  return validatePlan({
    parts,
    hasOrigin: () => true,
    evidenceTypes: EVIDENCE_TYPES,
    acceptance: ACCEPTANCE,
    contract: [],
    ...extra,
  })
}

test('normalizeParts：编号按位置补、路径归一、覆盖去重', () => {
  const parts = normalizeParts([
    { title: ' 甲 ', files: ['src\\a.js', './b.js'], covers: ['AC-1', 'AC-1'], dependsOn: '' },
  ])

  assert.deepEqual(parts[0], {
    id: 'P1',
    title: '甲',
    origin: '',
    dependsOn: [],
    files: ['src/a.js', 'b.js'],
    evidence: '',
    covers: ['AC-1'],
  })
  assert.deepEqual(normalizeParts(null), [])
})

test('合法计划返回空串', () => {
  assert.equal(check(plan()), '')
})

test('编号、标题、文件集的硬性要求', () => {
  // 断言完整文案：实现退化成相邻错误也能被抓出来。
  assert.equal(check([]), '计划里至少要有一个部分')
  assert.equal(
    check(normalizeParts([{ id: 'X1', title: '甲', files: ['a.js'] }])),
    '部分的编号「X1」不合法，应形如 P1',
  )
  assert.equal(
    check(normalizeParts([{ id: 'P1', title: '', files: ['a.js'] }])),
    '部分 P1 缺少标题',
  )
  assert.equal(
    check(normalizeParts([{ id: 'P1', title: '甲', files: [] }])),
    '部分 P1 没有声明涉及的文件集',
  )
  assert.equal(
    check(normalizeParts([{ id: 'P1', title: '甲', files: ['无'] }])),
    '部分 P1 的文件路径不能写成「无」',
  )
})

test('依赖：必须存在，且不能成环', () => {
  const missing = plan(
    { title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'], dependsOn: ['P9'] },
  )
  assert.equal(check(missing), '部分 P1 依赖了不存在的部分 P9')

  const cyclic = plan(
    { title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'], dependsOn: ['P2'] },
    { title: '乙', files: ['b.js'], evidence: 'test', covers: ['AC-1'], dependsOn: ['P1'] },
  )
  assert.equal(check(cyclic), '依赖成环：P1 → P2 → P1')
})

test('两个部分改同一批文件又没有先后：拒绝', () => {
  const overlapping = plan(
    { title: '甲', files: ['src/a.js'], evidence: 'test', covers: ['AC-1'] },
    { title: '乙', files: ['src'], evidence: 'test', covers: ['AC-1'] },
  )
  assert.equal(
    check(overlapping),
    '部分 P1 与 P2 都改 src/a.js，却没有先后关系（P1 → P2 或 P2 → P1）',
  )

  // 有先后依赖就允许。
  const ordered = plan(
    { title: '甲', files: ['src/a.js'], evidence: 'test', covers: ['AC-1'] },
    { title: '乙', files: ['src'], evidence: 'test', covers: ['AC-1'], dependsOn: ['P1'] },
  )
  assert.equal(check(ordered), '')
})

test('覆盖：不认识的标准被拒，没人管的标准也是计划缺陷', () => {
  const unknown = plan({ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-9'] })
  assert.equal(
    check(unknown),
    '部分 P1 覆盖了不存在的验收标准 AC-9：先看看 acceptance.md 里有哪些编号',
  )

  const uncovered = plan({ title: '甲', files: ['a.js'], evidence: 'test', covers: [] })
  assert.equal(
    check(uncovered),
    '验收标准 AC-1「能看见」没有任何部分覆盖：要么把它归给一个部分，要么把它删掉',
  )
})

test('契约文件与来源：动验收依据要被拒，来源必须真的存在', () => {
  const touching = plan({ title: '甲', files: ['docs/契约.md'], evidence: 'test', covers: ['AC-1'] })
  assert.equal(
    check(touching, { contract: [{ path: 'docs/契约.md' }] }),
    '部分 P1 要改契约文件「docs/契约.md」：验收依据不许动，换个活法',
  )

  const withOrigin = plan({
    title: '甲',
    files: ['a.js'],
    evidence: 'test',
    covers: ['AC-1'],
    origin: '01-do-login',
  })
  assert.equal(
    check(withOrigin, { hasOrigin: () => false }),
    '部分 P1 指向的来源「01-do-login」找不到：先确认 .scratch/ 里的文件名',
  )
  assert.equal(check(withOrigin, { hasOrigin: () => true }), '')
})

test('证据类型跟着配置走', () => {
  const odd = plan({ title: '甲', files: ['a.js'], evidence: 'review', covers: ['AC-1'] })
  assert.equal(
    check(odd, { evidenceTypes: ['test'] }),
    '部分 P1 的证据类型「review」不认识；只接受 test',
  )
  assert.equal(check(odd, { evidenceTypes: ['test', 'review'] }), '')
})

test('pathsOverlap：文件本身或上级目录都算重叠', () => {
  assert.equal(pathsOverlap('a/b.js', 'a/b.js'), true)
  assert.equal(pathsOverlap('a/b.js', 'a'), true)
  assert.equal(pathsOverlap('a', 'a/b.js'), true)
  assert.equal(pathsOverlap('a/b.js', 'a/c.js'), false)
  // 反斜杠由调用方先归一（normalizeParts 会做），这里只比已经归一的路径。
  assert.equal(pathsOverlap(normalizePath('a\\b.js'), 'a/b.js'), true)
  assert.equal(pathsOverlap('a\\b.js', 'a/b.js'), false)
})
