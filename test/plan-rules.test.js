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
  assert.match(check([]), /至少要有一个部分/)
  assert.match(check(normalizeParts([{ id: 'X1', title: '甲', files: ['a.js'] }])), /编号/)
  assert.match(
    check(normalizeParts([{ id: 'P1', title: '', files: ['a.js'] }])),
    /缺少标题/,
  )
  assert.match(
    check(normalizeParts([{ id: 'P1', title: '甲', files: [] }])),
    /文件集/,
  )
  assert.match(
    check(normalizeParts([{ id: 'P1', title: '甲', files: ['无'] }])),
    /不能写成「无」/,
  )
})

test('依赖：必须存在，且不能成环', () => {
  const missing = plan(
    { title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'], dependsOn: ['P9'] },
  )
  assert.match(check(missing), /P9|依赖/)

  const cyclic = plan(
    { title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'], dependsOn: ['P2'] },
    { title: '乙', files: ['b.js'], evidence: 'test', covers: ['AC-1'], dependsOn: ['P1'] },
  )
  assert.match(check(cyclic), /环|依赖/)
})

test('两个部分改同一批文件又没有先后：拒绝', () => {
  const overlapping = plan(
    { title: '甲', files: ['src/a.js'], evidence: 'test', covers: ['AC-1'] },
    { title: '乙', files: ['src'], evidence: 'test', covers: ['AC-1'] },
  )
  assert.match(check(overlapping), /同一片文件|重叠|先后/)

  // 有先后依赖就允许。
  const ordered = plan(
    { title: '甲', files: ['src/a.js'], evidence: 'test', covers: ['AC-1'] },
    { title: '乙', files: ['src'], evidence: 'test', covers: ['AC-1'], dependsOn: ['P1'] },
  )
  assert.equal(check(ordered), '')
})

test('覆盖：不认识的标准被拒，没人管的标准也是计划缺陷', () => {
  const unknown = plan({ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-9'] })
  assert.match(check(unknown), /AC-9|覆盖/)

  const uncovered = plan({ title: '甲', files: ['a.js'], evidence: 'test', covers: [] })
  assert.match(check(uncovered), /覆盖|没人/)
})

test('契约文件与来源：动验收依据要被拒，来源必须真的存在', () => {
  const touching = plan({ title: '甲', files: ['docs/契约.md'], evidence: 'test', covers: ['AC-1'] })
  assert.match(
    check(touching, { contract: [{ path: 'docs/契约.md' }] }),
    /契约|验收依据/,
  )

  const withOrigin = plan({
    title: '甲',
    files: ['a.js'],
    evidence: 'test',
    covers: ['AC-1'],
    origin: '01-do-login',
  })
  assert.match(check(withOrigin, { hasOrigin: () => false }), /来源/)
  assert.equal(check(withOrigin, { hasOrigin: () => true }), '')
})

test('证据类型跟着配置走', () => {
  const odd = plan({ title: '甲', files: ['a.js'], evidence: 'review', covers: ['AC-1'] })
  assert.match(check(odd, { evidenceTypes: ['test'] }), /证据/)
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
