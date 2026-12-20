import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  approvalPatch,
  brokenContractPaths,
  criteriaPatch,
  refreshCheckApprovals,
  registrationPatch,
} from '../lib/criteria.js'
import { checkFingerprint } from '../lib/documents.js'

/**
 * 「这份验收标准被收下了」= 四把指纹一起更新。
 * 以前这件事散在五个动作里靠记性；现在能直接喂数据测。
 */

const check = (command) => ({
  kind: 'command',
  command,
  expectExit: 0,
  allowEmptyOutput: true,
  proves: `命令 ${command} 跑完且退出码为 0`,
  notProves: '没有覆盖这条命令之外的其它行为',
})
const ACCEPTANCE = [
  { id: 'AC-1', text: '甲', check: check('a') },
  { id: 'AC-2', text: '乙', check: { kind: 'judgement', lookFor: '用户亲眼确认乙' } },
]
const AT = '2026-11-23T06:00:00.000Z'

test('登记编号：全部标成「未退役」，编号即身份', () => {
  assert.deepEqual(registrationPatch(ACCEPTANCE), {
    acceptanceIds: [
      { id: 'AC-1', retired: false },
      { id: 'AC-2', retired: false },
    ],
  })
})

test('批准：四把指纹一起写（内容、编号、每条检查、契约文件）', () => {
  const project = {
    acceptanceIds: [{ id: 'AC-1', retired: false }],
    contract: [{ path: 'test/run.js', hash: '' }],
  }
  const files = { 'test/run.js': 'abc123' }

  const applied = approvalPatch({
    project,
    acceptance: ACCEPTANCE,
    at: AT,
    fileHash: (path) => files[path],
  })

  assert.ok(applied.patch, applied.problem)
  assert.equal(typeof applied.patch.acceptanceHash, 'string')
  assert.notEqual(applied.patch.acceptanceHash, '')
  // AC-2 是新的：编号登记要补上；AC-1 保留、标成未退役。
  assert.deepEqual(applied.patch.acceptanceIds, [
    { id: 'AC-1', retired: false },
    { id: 'AC-2', retired: false },
  ])
  assert.equal(applied.patch.checkApprovals.length, 2)
  assert.equal(applied.patch.checkApprovals[0].at, AT)
  assert.equal(applied.patch.checkApprovals[0].chg, '')
  assert.deepEqual(applied.patch.contract, [{ path: 'test/run.js', hash: 'abc123' }])
})

test('批准：契约文件读不到就拒绝，不会「先钉个空指纹」', () => {
  const applied = approvalPatch({
    project: { acceptanceIds: [], contract: [{ path: 'test/run.js', hash: '' }] },
    acceptance: ACCEPTANCE,
    at: AT,
    fileHash: () => null,
  })

  assert.match(applied.problem, /读不到/)
  assert.equal(applied.patch, undefined)
})

test('重开标准：只补内容指纹与编号登记，检查指纹等下次批准', () => {
  // AC-1 还在用、AC-2 是新加的：重开时要把它补进登记。
  const reopened = criteriaPatch({
    project: { acceptanceIds: [{ id: 'AC-1', retired: false }] },
    acceptance: ACCEPTANCE,
  })

  assert.ok(reopened.patch, reopened.problem)
  assert.equal(Object.keys(reopened.patch).sort().join(','), 'acceptanceHash,acceptanceIds')
  assert.deepEqual(reopened.patch.acceptanceIds, [
    { id: 'AC-1', retired: false },
    { id: 'AC-2', retired: false },
  ])
})

test('单独批准检查：只动这几条，其余的批准时间保留', () => {
  const project = {
    acceptance: ACCEPTANCE,
    checkApprovals: [
      { id: 'AC-1', hash: 'old1', at: '2026-01-01T00:00:00.000Z', chg: '' },
      { id: 'AC-2', hash: 'old2', at: '2026-01-01T00:00:00.000Z', chg: '' },
    ],
  }

  const refreshed = refreshCheckApprovals({ project, ids: ['AC-2'], at: AT })

  assert.ok(refreshed.patch, refreshed.problem)
  const [one, two] = refreshed.patch.checkApprovals
  assert.equal(one.at, '2026-01-01T00:00:00.000Z', '没被点名的保留原来的批准时间')
  assert.equal(two.at, AT)
  assert.equal(two.chg, AT)
})

test('单独批准检查：编号不存在就拒绝', () => {
  const refreshed = refreshCheckApprovals({ project: { acceptance: ACCEPTANCE }, ids: ['AC-9'], at: AT })

  assert.match(refreshed.problem, /AC-9/)
})

test('契约文件被动过：只报那些路径；没有契约文件就什么都不报', () => {
  const project = { contract: [{ path: 'a.js', hash: 'h1' }, { path: 'b.js', hash: 'h2' }] }
  const files = { 'a.js': 'h1', 'b.js': 'changed' }

  assert.deepEqual(brokenContractPaths(project, (path) => files[path]), ['b.js'])
  assert.deepEqual(brokenContractPaths({ contract: [] }, () => null), [])
})

test('批准：缺声明的旧检查被点名拒绝，不写任何指纹', () => {
  const applied = approvalPatch({
    project: { acceptanceIds: [], contract: [] },
    acceptance: [
      { id: 'AC-1', text: '甲', check: { kind: 'command', command: 'a', expectExit: 0, allowEmptyOutput: true } },
      { id: 'AC-2', text: '乙', check: { kind: 'judgement' } },
    ],
    at: AT,
  })

  assert.equal(applied.patch, undefined)
  assert.match(applied.problem, /AC-1/)
  assert.match(applied.problem, /证明了什么/)
  assert.match(applied.problem, /没证明什么/)
  assert.match(applied.problem, /AC-2/)
  assert.match(applied.problem, /请你看什么/)
})

test('单独批准检查：缺声明的旧检查不写入批准；改了声明则指纹与批准时间一起更新', () => {
  const missing = refreshCheckApprovals({
    project: {
      acceptance: [{ id: 'AC-1', text: '甲', check: { kind: 'judgement' } }],
      checkApprovals: [{ id: 'AC-1', hash: 'old', at: '2026-01-01T00:00:00.000Z', chg: '' }],
    },
    ids: ['AC-1'],
    at: AT,
  })
  assert.equal(missing.patch, undefined)
  assert.match(missing.problem, /AC-1/)
  assert.match(missing.problem, /请你看什么/)

  const project = {
    acceptance: [{ id: 'AC-1', text: '甲', check: { kind: 'judgement', lookFor: '看新声明' } }],
    checkApprovals: [{ id: 'AC-1', hash: 'old', at: '2026-01-01T00:00:00.000Z', chg: '' }],
  }
  const refreshed = refreshCheckApprovals({ project, ids: ['AC-1'], at: AT })
  assert.ok(refreshed.patch, refreshed.problem)
  assert.equal(refreshed.patch.checkApprovals[0].at, AT)
  assert.equal(refreshed.patch.checkApprovals[0].chg, AT)
  assert.notEqual(refreshed.patch.checkApprovals[0].hash, 'old')
})

// ── 整体核对进入计划批准契约 ────────────────────────────────

const VERIFY = {
  kind: 'command',
  command: 'node test/run.js',
  proves: 'node test/run.js 退出码 0，说明全量用例跑过',
  notProves: '没验证真实界面交互',
}

test('批准：整体核对写自己的一把批准指纹，不占 AC 编号、不进 checkApprovals', () => {
  const project = { acceptanceIds: [], contract: [], verify: VERIFY }
  const applied = approvalPatch({ project, acceptance: ACCEPTANCE, at: AT })

  assert.ok(applied.patch, applied.problem)
  assert.deepEqual(applied.patch.verifyApproval, { hash: checkFingerprint(VERIFY), at: AT })
  assert.equal(applied.patch.checkApprovals.length, 2, 'checkApprovals 里还是那两条 AC')
  assert.equal(
    applied.patch.checkApprovals.some((entry) => entry.id === '整体核对'),
    false,
  )
})

test('批准：整体核对缺声明时点名拒绝，不写任何指纹', () => {
  const missing = { kind: 'command', command: 'node test/run.js' }
  const applied = approvalPatch({
    project: { acceptanceIds: [], contract: [], verify: missing },
    acceptance: ACCEPTANCE,
    at: AT,
  })

  assert.equal(applied.patch, undefined)
  assert.match(applied.problem, /整体核对/)
  assert.match(applied.problem, /证明了什么/)
  assert.match(applied.problem, /没证明什么/)
})

test('只重钉整体核对：patch 只有 verifyApproval，不碰 AC 检查批准 / 内容指纹 / 编号 / 契约', () => {
  const checkApprovals = [
    { id: 'AC-1', hash: 'old1', at: '2026-01-01T00:00:00.000Z', chg: '2026-02-01T00:00:00.000Z' },
    { id: 'AC-2', hash: 'old2', at: '2026-01-01T00:00:00.000Z', chg: '' },
  ]
  const project = {
    acceptanceIds: [{ id: 'AC-1', retired: false }],
    contract: [],
    checkApprovals,
    acceptanceHash: 'keep-me',
    verify: VERIFY,
  }

  const reapproved = approvalPatch({
    project,
    acceptance: ACCEPTANCE,
    at: AT,
    reapproveVerify: true,
  })

  assert.ok(reapproved.patch, reapproved.problem)
  assert.deepEqual(Object.keys(reapproved.patch), ['verifyApproval'])
  assert.deepEqual(reapproved.patch.verifyApproval, { hash: checkFingerprint(VERIFY), at: AT })
  assert.deepEqual(project.checkApprovals, checkApprovals, '传给它的 project 不被改写')
})

test('只重钉整体核对：整体核对缺声明时同样拒绝', () => {
  const reapproved = approvalPatch({
    project: {
      acceptanceIds: [],
      contract: [],
      verify: { kind: 'command', command: 'node test/run.js' },
    },
    acceptance: ACCEPTANCE,
    at: AT,
    reapproveVerify: true,
  })

  assert.equal(reapproved.patch, undefined)
  assert.match(reapproved.problem, /整体核对/)
  assert.match(reapproved.problem, /证明了什么/)
  assert.match(reapproved.problem, /没证明什么/)
})
