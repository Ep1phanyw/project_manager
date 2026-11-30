import { test } from 'node:test'
import assert from 'node:assert/strict'

import { REPORTS, approved, twoParts, writeRecords } from './world.js'

/**
 * 同一份判定必须只有一套话：裁决（decision.js）与状态机的闸门都走 `waitingOf`。
 *
 * 以前这里有两套：面板按记录判「有东西在等」，派分按自己的 filter 判「可以派」。
 * 漂移的后果是——面板说有东西在等，用户点进去却派得动；或反过来，用户以为没事，
 * 派分一次次被同一个理由挡住。这两条用例把两边钉在一起。
 */

test('阻塞：裁决说要解除，派分也拒绝并说「报了阻塞」', async () => {
  const { state } = approved({ runChild: async () => ({ ok: true, report: REPORTS.blocked }) })
  await state.dispatchNext({})

  const { project } = state.status()
  assert.equal(project.decision.kind, 'unblock')
  assert.equal(project.decision.partId, 'P1')

  const next = state.nextPart()
  assert.equal(next.ok, false, '有部分在等用户时不该还能派')
  assert.match(next.problem, /报了阻塞/)
})

test('待确认：裁决说说要确认，派分也拒绝并说「等你确认」', async () => {
  const { state } = approved({ runChild: async () => ({ ok: true, report: REPORTS.pending }) })
  await state.dispatchNext({})

  const { project } = state.status()
  assert.equal(project.decision.kind, 'confirm-part')
  assert.equal(project.decision.partId, 'P1')

  const next = state.nextPart()
  assert.equal(next.ok, false)
  assert.match(next.problem, /等你确认/)
})

test('多个部分同时在等确认：裁决与状态机说的是同一句「记录坏了」', () => {
  const { state, store } = twoParts()
  // 手写台账：两个部分都停在「待确认」—— 这是坏状态，不是两张卡。
  writeRecords(store, [
    { partId: 'P1', status: 'needs-user-verification', summary: '甲好了' },
    { partId: 'P2', status: 'needs-user-verification', summary: '乙好了' },
  ])

  const { project } = state.status()
  assert.equal(project.decision.kind, null)
  assert.match(project.decision.problem, /这不正常/)

  const decide = state.confirmPart({ by: 'user' })
  assert.equal(decide.ok, false)
  // 同一句原话：展示面与状态机不许各自造一种说法。
  assert.equal(decide.problem, project.decision.problem)
})
