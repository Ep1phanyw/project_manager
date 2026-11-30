import { test } from 'node:test'
import assert from 'node:assert/strict'

import { detectExpectedRange, versionInRange } from '../lib/doctor.js'

/** 本插件声明的范围就是这一条：`>=0.2.3-alpha.2 <0.4.0`。 */
const RANGE = '>=0.2.3-alpha.2 <0.4.0'

test('包自己声明的范围能读出来，且用它判版本', () => {
  assert.equal(detectExpectedRange(), RANGE)

  assert.equal(versionInRange('0.2.3-alpha.2', RANGE), true, '下界本身算在范围里')
  assert.equal(versionInRange('0.2.3', RANGE), true)
  assert.equal(versionInRange('0.3.9', RANGE), true)
  assert.equal(versionInRange('0.4.0', RANGE), false, '上界不含')
  assert.equal(versionInRange('0.2.2', RANGE), false)
  assert.equal(versionInRange('0.1.0', RANGE), false)
  assert.equal(versionInRange('v0.3.0', RANGE), true, '带 v 前缀也认')
})

test('预发布版按 semver 比，不是「同 core 就算相等」', () => {
  assert.equal(versionInRange('0.2.3-alpha.2', '>=0.2.3-alpha.10'), false)
  assert.equal(versionInRange('0.2.3-alpha.10', '>=0.2.3-alpha.2'), true)
  assert.equal(versionInRange('0.2.3-alpha.2', '0.2.3-alpha.2'), true)
  assert.equal(versionInRange('0.2.3', '0.2.3-alpha.2'), false, '正式版大于同号预发布')
})

test('只有上界时没有隐含下界', () => {
  assert.equal(versionInRange('0.2.3', '<=0.4.0'), true)
  assert.equal(versionInRange('0.4.0', '<=0.4.0'), true)
  assert.equal(versionInRange('0.4.1', '<=0.4.0'), false)
})

test('缺 patch 的边界按 0 补齐', () => {
  assert.equal(versionInRange('0.2.0', '>=0.2 <0.4'), true)
  assert.equal(versionInRange('0.3.9', '>=0.2 <0.4'), true)
  assert.equal(versionInRange('0.4.0', '>=0.2 <0.4'), false)
  assert.equal(versionInRange('0.1.0', '>=0.2 <0.4'), false, '以前这里会被误判成在范围内')
})

test('^ 与 ~ 按 semver 展开，0.x 的 ^ 不跨 minor', () => {
  assert.equal(versionInRange('0.2.3', '^0.2.3'), true)
  assert.equal(versionInRange('0.2.9', '^0.2.3'), true)
  assert.equal(versionInRange('0.3.0', '^0.2.3'), false)
  assert.equal(versionInRange('1.5.0', '^1.2.3'), true)
  assert.equal(versionInRange('2.0.0', '^1.2.3'), false)
  assert.equal(versionInRange('1.2.9', '~1.2.3'), true)
  assert.equal(versionInRange('1.3.0', '~1.2.3'), false)
})

test('裸版本是精确匹配，不是前缀', () => {
  assert.equal(versionInRange('0.2.3', '0.2.3'), true)
  assert.equal(versionInRange('0.2.4', '0.2.3'), false)
})

test('|| 是多选一，不是只看第一段', () => {
  assert.equal(versionInRange('0.5.0', '0.1.0 || 0.5.0'), true)
  assert.equal(versionInRange('0.3.0', '0.1.0 || 0.5.0'), false)
})

test('判不了就说判不了，不猜', () => {
  assert.equal(versionInRange('latest', RANGE), null)
  assert.equal(versionInRange('0.3.0', '约等于 0.3'), null)
  assert.equal(versionInRange('0.3.0', ''), null)
  assert.equal(versionInRange('', RANGE), null)
})
