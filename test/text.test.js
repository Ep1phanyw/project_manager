import { test } from 'node:test'
import assert from 'node:assert/strict'

import { listOf, normalizePath, reasonOf, slugOf, trimmedText } from '../lib/text.js'

test('trimmedText：只认字符串，其余给空串', () => {
  assert.equal(trimmedText('  x  '), 'x')
  assert.equal(trimmedText(''), '')
  assert.equal(trimmedText(undefined), '')
  assert.equal(trimmedText(null), '')
  assert.equal(trimmedText(3), '')
})

test('listOf：去掉空项、去空白、不做别的清洗', () => {
  assert.deepEqual(listOf([' a ', '', 'b', null, 3]), ['a', 'b'])
  assert.deepEqual(listOf('不是数组'), [])
  assert.deepEqual(listOf(undefined), [])
})

test('slugOf：空白换成连字符', () => {
  assert.equal(slugOf('我的 项目'), '我的-项目')
  assert.equal(slugOf('a'), 'a')
})

test('normalizePath：统一成 /、去掉 ./ 与结尾的 /', () => {
  assert.equal(normalizePath('src\\登录\\a.js'), 'src/登录/a.js')
  assert.equal(normalizePath('./src/a.js'), 'src/a.js')
  assert.equal(normalizePath('src/a/'), 'src/a')
  assert.equal(normalizePath('./'), '')
})

test('reasonOf：拿得到 message 就拿，拿不到就转成字符串', () => {
  assert.equal(reasonOf(new Error('炸了')), '炸了')
  assert.equal(reasonOf('字符串'), '字符串')
  assert.equal(reasonOf({ a: 1 }), '[object Object]')
})
