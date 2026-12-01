import { test } from 'node:test'
import assert from 'node:assert/strict'

import { approved } from './world.js'

/**
 * 回归：读路径曾经用写路径的校验器解析计划。
 *
 * 流程：用户手改 acceptance.md 加一条新标准 → /manager criteria。
 * 此时旧计划与当前标准「对不上」（新标准还没人覆盖），校验器拒绝解析，
 * 读出来 parts 就是空的 —— 于是重新提交计划时「定义没变的部分」全被判成
 * 变了，已验收的记录整批丢掉。读路径不该因为语义不一致就看不见结构。
 */

function acceptanceFile() {
  return [
    '# 验收标准',
    '',
    '## [AC-1] 能看见',
    '',
    '- 检查：命令 check',
    '- 期望退出码：0',
    '- 允许空输出：是',
    '',
    '## [AC-2] 新加的一条',
    '',
    '- 检查：判断型',
    '',
  ].join('\n')
}

test('手改验收标准后计划暂时「对不上」，也要看得见部分；重提交时已验收的记录不丢', async () => {
  const { state, store } = approved()
  await state.dispatchNext({})
  assert.equal(state.status().project.records.length, 1, '先有一条子对话回报')

  // 用户手改标准，加一条还没人覆盖的 AC-2。
  store.write('demo', { acceptance: acceptanceFile() })
  const reopened = state.reopenCriteria({ by: 'user' })
  assert.equal(reopened.ok, true, reopened.problem)

  const loaded = state.status()
  assert.equal(loaded.ok, true)
  // 计划确实与当前标准对不上（这是要报出来的），但部分必须还在。
  assert.match(loaded.project.planProblem, /AC-2/)
  assert.equal(loaded.project.parts.length, 1)

  // 重新提交：P1 定义一字未改，新增 P2 覆盖 AC-2。
  const submitted = state.submitPlan({
    parts: [
      { title: '甲', files: ['src/甲.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '乙', files: ['src/乙.js'], evidence: 'test', covers: ['AC-2'] },
    ],
  })
  assert.equal(submitted.ok, true, submitted.problem)
  assert.equal(submitted.kept, 1, 'P1 的定义没变，它的记录要留下')

  const records = state.status().project.records
  assert.equal(records.length, 1)
  assert.equal(records[0].partId, 'P1')
})
