/**
 * 整体核对：项目级命令检查，跟普通命令检查同形（命令 + 两项声明），
 * 随计划批准一起生效；改命令或任一声明，当前计划批准失效、要重新批准计划。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createProjectState } from '../lib/project-state.js'
import { checkFingerprint } from '../lib/documents.js'
import { formatApprovalMaterial, formatStatus } from '../lib/format.js'
import { registerTools } from '../lib/tool-defs.js'
import { memoryStore } from './memory-store.js'
import { checked, judged } from './fixtures.js'
import { REVIEW, approved } from './world.js'

const AT = '2026-11-23T00:00:00.000Z'
const AT1 = '2026-11-23T01:00:00.000Z'
const AT2 = '2026-11-23T02:00:00.000Z'
const AT3 = '2026-11-23T03:00:00.000Z'

const DONE = {
  status: 'done',
  summary: '做完了',
  evidence: ['test：157/157 通过'],
  review: REVIEW,
}

const OVERALL = {
  kind: 'command',
  command: 'node test/run.js',
  proves: 'node test/run.js 退出码 0 且输出 157 passed，说明这 157 条用例跑过',
  notProves: '没验证真实 DSH 里的界面交互',
}

const ONE_PART = [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }]

/** 一个干净的状态机：命令检查走假执行器，整体核对默认返回成功。 */
function machine({ store = memoryStore(), clock = { at: AT }, runVerify, ...extra } = {}) {
  const state = createProjectState({
    store,
    now: () => Date.parse(clock.at),
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => ({ ok: true, report: DONE }),
    runVerify: runVerify ?? (() => ({ ok: true, code: 0, output: '157 passed' })),
    ...extra,
  })
  return { state, store, clock }
}

/** 已批准、带整体核对的项目。 */
function approvedWithVerify({
  verify = OVERALL,
  acceptance = checked(['一条']),
  parts = ONE_PART,
  ...options
} = {}) {
  const built = machine(options)
  const started = built.state.startProject({
    name: 'demo',
    goal: '做点事',
    acceptance,
    verify,
  })
  assert.equal(started.ok, true, started.problem)
  const planned = built.state.submitPlan({ parts })
  assert.equal(planned.ok, true, planned.problem)
  const approved = built.state.approvePlan({ by: 'user' })
  assert.equal(approved.ok, true, approved.problem)
  return built
}

/** 把整体核对改回「旧项目只有命令」的样子：去掉两项声明与整体核对批准记录。 */
function asLegacyOverall(projectDoc) {
  return projectDoc
    .replace(/^整体核对批准：.*\n/m, '')
    .replace(/^证明了什么：.*\n/m, '')
    .replace(/^没证明什么：.*\n/m, '')
}

// ── 立项与文件往返 ─────────────────────────────────────────

test('整体核对是带两项声明的检查对象：写进 project.md、读回来、换个实例还在', () => {
  const { store, state } = machine()
  const started = state.startProject({
    name: 'demo',
    goal: '做点事',
    acceptance: checked(['一条']),
    verify: OVERALL,
  })
  assert.equal(started.ok, true, started.problem)

  const written = store.read('demo').project
  assert.match(written, /## 核对/)
  assert.match(written, /命令：node test\/run\.js/)
  assert.match(written, /证明了什么：node test\/run\.js 退出码 0 且输出 157 passed/)
  assert.match(written, /没证明什么：没验证真实 DSH 里的界面交互/)
  assert.match(written, /格式：2/)

  const reopened = createProjectState({ store, runCommand: () => ({ code: 0, output: 'ok' }) })
  const { project } = reopened.status('demo')
  assert.deepEqual(project.verify, OVERALL)
})

test('立项拒绝纯命令、缺声明、半套、错误类型与非法内容，并点名整体核对', () => {
  const cases = [
    ['node test/run.js', [/整体核对/, /检查对象/]],
    [{ kind: 'command', command: 'node test/run.js', proves: '写了一半' }, [/整体核对/, /没证明什么/]],
    [{ command: 'node test/run.js' }, [/整体核对/, /证明了什么/, /没证明什么/]],
    [
      { kind: 'judgement', command: 'x', proves: 'a', notProves: 'b' },
      [/整体核对/, /只能是命令检查/],
    ],
    [
      { kind: 'command', command: 'node a.js\nnode b.js', proves: 'a', notProves: 'b' },
      [/整体核对/, /换行/],
    ],
    [
      { kind: 'command', command: 'x', proves: '   ', notProves: 'b' },
      [/整体核对/, /证明了什么/, /空/],
    ],
    [
      { kind: 'command', command: 'x', proves: 'a', notProves: '字'.repeat(301) },
      [/整体核对/, /没证明什么/, /300/],
    ],
    [
      { kind: 'command', command: 'x', proves: 'a', notProves: 'b', expectExit: 1 },
      [/整体核对/, /不接受字段/],
    ],
  ]

  for (const [verify, patterns] of cases) {
    const { state } = machine()
    const result = state.startProject({
      name: 'demo',
      goal: '做点事',
      acceptance: checked(['一条']),
      verify,
    })
    assert.equal(result.ok, false, JSON.stringify(verify))
    for (const pattern of patterns) assert.match(result.problem, pattern)
    assert.equal(state.status('demo').ok, false, '被拒时没有落盘')
  }
})

test('旧 ## 核对 只有命令：照读并标「旧检查」；写一半、声明在命令前、重复都读不出来', () => {
  const base = {
    acceptance:
      '# 验收标准\n\n## [AC-1] 能看见\n\n- 检查：判断型\n- 请你看什么：亲眼看一眼界面\n',
    plan: '# 计划\n\n## [P1] 甲\n\n- 依赖：无\n- 证据：test\n- 覆盖：AC-1\n- 文件：a.js\n',
    parts: '# 部分记录\n',
  }
  const projectOf = (verifyBody) =>
    [
      '# demo',
      '',
      '阶段：executing',
      '',
      '格式：2',
      '',
      '## 目标',
      '',
      '做点事',
      '',
      '## 核对',
      '',
      verifyBody,
      '',
      '## 审批',
      '',
      '- 2026-11-23T05:00:00.000Z 批准',
      '',
    ].join('\n')

  const legacyStore = memoryStore()
  legacyStore.write('demo', { ...base, project: projectOf('命令：node test/run.js') })
  const legacy = createProjectState({ store: legacyStore })
  const loaded = legacy.status('demo')
  assert.equal(loaded.ok, true, loaded.problem)
  assert.deepEqual(loaded.project.verify, { kind: 'command', command: 'node test/run.js' })
  assert.equal(loaded.project.verifyMissingClaims, true)
  assert.equal(loaded.project.verifyPending, false, '旧的整体核对缺声明不额外撤销已批准计划')
  assert.equal(loaded.project.approved, true)

  const text = formatStatus(loaded.project)
  assert.match(text, /整体核对/)
  assert.match(text, /证明了什么：未声明证明范围（旧检查）/)
  assert.match(text, /没证明什么：未声明证明范围（旧检查）/)
  assert.match(text, /整体核对还缺声明/)

  const broken = [
    ['命令：node test/run.js\n证明了什么：只写了一半', /没证明什么/],
    ['证明了什么：写在前面\n没证明什么：写在后面\n命令：node test/run.js', /命令：.*之后/],
    ['命令：node test/run.js\n证明了什么：a\n证明了什么：b\n没证明什么：c', /重复/],
    ['命令：node test/run.js\n证明了什么：a\n没证明什么：b\n请你看什么：c', /只接受/],
  ]
  for (const [body, pattern] of broken) {
    const store = memoryStore()
    store.write('demo', { ...base, project: projectOf(body) })
    const result = createProjectState({ store }).status('demo')
    assert.equal(result.ok, false, body)
    assert.match(result.problem, /状态文件读不懂/)
    assert.match(result.problem, pattern)
  }
})

test('计划批准要求整体核对两项声明写全：旧整体核对缺声明时点名拒绝、不写盘', () => {
  const { store, state } = machine()
  assert.equal(
    state.startProject({ name: 'demo', goal: '做点事', acceptance: checked(['一条']), verify: OVERALL }).ok,
    true,
  )
  assert.equal(state.submitPlan({ parts: ONE_PART }).ok, true)

  // 模拟旧项目：整体核对只剩命令，两项声明都没了。
  store.write('demo', { project: asLegacyOverall(store.read('demo').project) })
  const before = store.read('demo').project

  const result = state.approvePlan({ by: 'user' })
  assert.equal(result.ok, false)
  assert.match(result.problem, /整体核对/)
  assert.match(result.problem, /证明了什么/)
  assert.match(result.problem, /没证明什么/)
  assert.match(result.problem, /approve/)
  assert.equal(store.read('demo').project, before, '拒绝时一字不写')
  assert.deepEqual(
    state.status('demo').project.approvals.filter((record) => record.kind === 'approved'),
    [],
  )
})

// ── 批准、失效与重批 ───────────────────────────────────────

test('批准写下独立的整体核对指纹（不占 AC 编号）；改整体核对命令让计划批准失效并回到待批准', async () => {
  const { store, state, clock } = approvedWithVerify()
  const before = state.status('demo').project

  assert.equal(before.verifyApproval.at, AT)
  assert.match(before.verifyApproval.hash, /^[0-9a-f]{16}$/)
  assert.equal(before.verifyApproval.hash, checkFingerprint(before.verify))
  assert.equal(before.checkApprovals.length, 1, '整体核对不进 AC 的单条批准')
  assert.equal(before.checkApprovals.some((entry) => entry.id === '整体核对'), false)
  assert.ok(
    store.read('demo').project.includes(`整体核对批准：${before.verifyApproval.hash} ${AT}`),
    '整体核对批准指纹独立写在 project.md 里',
  )

  // 只改整体核对的命令。
  store.write('demo', {
    project: store.read('demo').project.replace('命令：node test/run.js', '命令：node test/run-all.js'),
  })

  const changed = state.status('demo').project
  assert.equal(changed.verifyPending, true)
  assert.equal(changed.phase, 'awaiting-approval')
  assert.equal(changed.approved, false)
  assert.equal(changed.decision.kind, 'approve-plan', '复用既有待批准计划的裁决，不新增第五种')
  assert.equal(changed.decision.verifyPending, true)
  assert.equal(changed.decision.overallCheck.command, 'node test/run-all.js')
  assert.deepEqual(
    changed.decision.overallCheck.claims.map((claim) => claim.text),
    [OVERALL.proves, OVERALL.notProves],
    '重批界面能看到新的整体核对与两项声明',
  )
  const changedText = formatStatus(changed)
  assert.match(changedText, /整体核对：/)
  assert.match(changedText, /检查：命令 node test\/run-all\.js/)
  assert.match(changedText, /这次批准之后被改过/)
  assert.match(changedText, /重新批准计划/)

  // 失效期间：派分、验收、收尾、单条批准与收尾确认全被挡住。
  const blocked = await state.dispatchAll()
  assert.equal(blocked.ok, false)
  assert.match(blocked.problem, /整体核对/)
  assert.match(blocked.problem, /重新批准/)
  assert.equal((await state.dispatchNext()).ok, false)
  assert.equal(state.nextPart().ok, false)
  for (const result of [
    state.verifyPart({ part: 'P1' }),
    state.acceptRun({ summary: '逐条跑过', evidence: ['test：全过'] }),
    state.approveCriteria({ by: 'user' }),
    state.acceptProject({ by: 'user' }),
  ]) {
    assert.equal(result.ok, false)
    assert.match(result.problem, /整体核对/)
    assert.match(result.problem, /重新批准/)
  }

  // 不用重交计划：直接 /manager approve 重新批准。
  clock.at = AT1
  const reapproved = state.approvePlan({ by: 'user' })
  assert.equal(reapproved.ok, true, reapproved.problem)
  assert.equal(reapproved.verifyReapproved, true)

  const after = state.status('demo').project
  assert.equal(after.phase, 'executing')
  assert.equal(after.approved, true)
  assert.equal(after.verifyPending, false)
  assert.equal(after.verifyApproval.hash, checkFingerprint(after.verify))
  assert.notEqual(after.verifyApproval.hash, before.verifyApproval.hash)
  assert.equal(after.verifyApproval.at, AT1)
  assert.deepEqual(after.checkApprovals, before.checkApprovals, 'AC 检查的批准时间与指纹不被重置')
  assert.equal(after.acceptanceHash, before.acceptanceHash)
  assert.deepEqual(after.acceptanceIds, before.acceptanceIds)
  assert.equal(after.approvals.filter((record) => record.kind === 'approved').length, 2, '追加一条批准记录')
  assert.equal(after.approvals.at(-1).kind, 'approved')
  assert.equal(after.decision.kind, null)
  assert.equal(state.nextPart().ok, true, '重新批准后可以继续派分')
})

test('改任一声明同样让计划批准失效；重新批准只重钉整体核对，不重置 AC 批准与「需重验」时间', async () => {
  const acceptance = checked(['能登录', '能退出'])
  const { store, state, clock } = approvedWithVerify({
    acceptance,
    parts: [{ title: '做全套', files: ['a.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] }],
  })

  assert.equal((await state.dispatchAll()).ok, true)
  assert.equal(state.verifyPart({ part: 'P1' }).ok, true)

  // AC-1 改声明 → 单独批准（AT1）→ 按旧检查通过的部分变成「需重验」。
  clock.at = AT1
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）',
        '证明了什么：命令 check 的退出码是 0，且输出里有通过字样',
      ),
  })
  assert.deepEqual(state.status('demo').project.pendingCriteria, ['AC-1'])
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)

  // AC-2 再改声明但不单独批准：它仍然是待批准的检查。
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）',
        '证明了什么：命令 check 的退出码是 0，且输出里有通过字样',
      ),
  })
  const beforeReapprove = state.status('demo').project
  assert.deepEqual(beforeReapprove.pendingCriteria, ['AC-2'])
  assert.equal(beforeReapprove.partStatus.P1, 'needs-reverify')
  assert.equal(
    beforeReapprove.checkApprovals.find((entry) => entry.id === 'AC-1').chg,
    AT1,
  )

  // 改整体核对的「没证明什么」。
  store.write('demo', {
    project: store
      .read('demo')
      .project.replace(
        `没证明什么：${OVERALL.notProves}`,
        '没证明什么：没验证真实 DSH 里的界面交互和五处裁决卡',
      ),
  })
  assert.equal(state.status('demo').project.verifyPending, true)

  clock.at = AT2
  const reapproved = state.approvePlan({ by: 'user' })
  assert.equal(reapproved.ok, true, reapproved.problem)
  assert.equal(reapproved.verifyReapproved, true)

  const after = state.status('demo').project
  assert.equal(after.verifyPending, false)
  assert.equal(after.verifyApproval.at, AT2)
  assert.deepEqual(after.checkApprovals, beforeReapprove.checkApprovals, 'AC 检查批准与「需重验」时间原样保留')
  assert.deepEqual(after.pendingCriteria, ['AC-2'], '仍待批准的 AC 检查保持待批准')
  assert.equal(after.partStatus.P1, 'needs-reverify', '「需重验」不被重批抹掉')
  assert.equal(after.checkApprovals.find((entry) => entry.id === 'AC-1').chg, AT1)

  // 改整体核对的「证明了什么」同样让批准失效，同样只重钉整体核对。
  clock.at = AT3
  store.write('demo', {
    project: store
      .read('demo')
      .project.replace(
        '证明了什么：node test/run.js 退出码 0 且输出 157 passed，说明这 157 条用例跑过',
        '证明了什么：node test/run.js 退出码 0，输出里有 157 passed',
      ),
  })
  assert.equal(state.status('demo').project.verifyPending, true)
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)
  const afterThird = state.status('demo').project
  assert.equal(afterThird.verifyApproval.at, AT3)
  assert.deepEqual(afterThird.checkApprovals, beforeReapprove.checkApprovals)
  assert.deepEqual(afterThird.pendingCriteria, ['AC-2'])
})

test('整体核对待重批时重新提交计划：记一条更新，批准后收下新整体核对，已验收的部分不重来', async () => {
  const { store, state, clock } = approvedWithVerify()
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1', reason: '对上' }).ok, true)
  const before = state.status('demo').project
  assert.equal(before.allPartsVerified, true)
  assert.equal(before.phase, 'acceptance')

  // 改整体核对的「没证明什么」：当前计划批准失效。
  store.write('demo', {
    project: store
      .read('demo')
      .project.replace(
        `没证明什么：${OVERALL.notProves}`,
        '没证明什么：没验证真实 DSH 里的界面交互和五处裁决卡',
      ),
  })
  assert.equal(state.status('demo').project.verifyPending, true)

  // 不直接重批，而是重新交一份计划：历史里要留一条「更新」，定义没变的部分保留记录。
  clock.at = AT1
  const resubmitted = state.submitPlan({ parts: ONE_PART })
  assert.equal(resubmitted.ok, true, resubmitted.problem)
  assert.equal(resubmitted.revised, true, '整体核对待重批时重交计划，历史里要留一条更新')
  assert.equal(resubmitted.kept, 1, '定义没变的部分保留验收记录')

  const awaiting = state.status('demo').project
  assert.equal(awaiting.phase, 'awaiting-approval')
  assert.equal(awaiting.verifyPending, false, '重交计划后是一条待批准的新计划，不再挂在整体核对失效上')
  assert.equal(awaiting.approvals.at(-1).kind, 'revised')
  assert.equal(awaiting.allPartsVerified, true, '重交计划不丢已验收记录')
  assert.equal(state.nextPart().ok, false, '新计划没批准前不能派分')

  // 这次是整份计划批准（不再是「只重钉整体核对」）：新整体核对与声明一起收下。
  const reapproved = state.approvePlan({ by: 'user' })
  assert.equal(reapproved.ok, true, reapproved.problem)
  assert.equal(reapproved.verifyReapproved, undefined, '重交计划后走的是整份计划批准')
  const after = state.status('demo').project
  assert.equal(after.verifyPending, false)
  assert.equal(after.verifyApproval.hash, checkFingerprint(after.verify))
  assert.equal(after.verifyApproval.at, AT1)
  assert.equal(after.verify.notProves, '没验证真实 DSH 里的界面交互和五处裁决卡')
  assert.deepEqual(after.checkApprovals, before.checkApprovals, '没变的 AC 检查批准原样保留')
  assert.equal(after.allPartsVerified, true, '已验收的部分不因重交计划 / 重批整体核对被作废')
  assert.equal(after.phase, 'acceptance', '剩下没做的还是收尾验收')
})

// ── 旧项目：只有命令的整体核对 ──────────────────────────────

test('旧整体核对缺声明：照常派分；验收 / 收尾 / 单条批准 / 重批前点名挡住，补写后先重批计划', async () => {
  const { store, state, clock } = approvedWithVerify()
  store.write('demo', { project: asLegacyOverall(store.read('demo').project) })

  const loaded = state.status('demo').project
  assert.equal(loaded.verifyMissingClaims, true)
  assert.equal(loaded.verifyPending, false)
  assert.equal(loaded.approved, true)
  const text = formatStatus(loaded)
  assert.match(text, /证明了什么：未声明证明范围（旧检查）/)
  assert.match(text, /整体核对还缺声明/)

  // 已批准计划下的派分不被声明缺失额外拦截。
  assert.equal((await state.dispatchAll()).ok, true)

  for (const [what, result] of [
    ['verifyPart', state.verifyPart({ part: 'P1' })],
    ['acceptRun', state.acceptRun({ summary: '逐条跑过', evidence: ['test：全过'] })],
    ['approveCriteria', state.approveCriteria({ by: 'user' })],
    ['approvePlan', state.approvePlan({ by: 'user' })],
    ['acceptProject', state.acceptProject({ by: 'user' })],
  ]) {
    assert.equal(result.ok, false, what)
    assert.match(result.problem, /整体核对/, what)
    assert.match(result.problem, /证明了什么/, what)
    assert.match(result.problem, /没证明什么/, what)
    assert.match(result.problem, /重新批准计划/, what)
  }

  // 补写两项声明（只动 project.md 的 `## 核对`，不改验收标准正文）。
  const before = state.status('demo').project
  store.write('demo', {
    project: store
      .read('demo')
      .project.replace(
        '命令：node test/run.js',
        `命令：node test/run.js\n证明了什么：${OVERALL.proves}\n没证明什么：${OVERALL.notProves}`,
      ),
  })

  // 指纹变了：整体核对批准失效，计划回到待批准，必须先重新批准计划。
  const repaired = state.status('demo').project
  assert.equal(repaired.verifyPending, true)
  assert.equal(repaired.phase, 'awaiting-approval')
  assert.equal(repaired.decision.kind, 'approve-plan')
  assert.equal(repaired.decision.overallCheck.missing, false)
  assert.equal((await state.dispatchAll()).ok, false)

  clock.at = AT1
  const reapproved = state.approvePlan({ by: 'user' })
  assert.equal(reapproved.ok, true, reapproved.problem)
  assert.equal(reapproved.verifyReapproved, true)

  const after = state.status('demo').project
  assert.equal(after.verifyPending, false)
  assert.equal(after.phase, 'executing')
  assert.equal(after.verifyApproval.hash, checkFingerprint(OVERALL))
  assert.deepEqual(after.checkApprovals, before.checkApprovals, '重批计划不重置 AC 检查的批准')
  assert.equal(after.approvals.filter((record) => record.kind === 'approved').length, 2)

  // 补齐并重批后，验收与收尾才能继续。
  const verified = state.verifyPart({ part: 'P1' })
  assert.equal(verified.ok, true, verified.problem)
  const run = state.acceptRun({ summary: '逐条跑过', evidence: ['test：全过'] })
  assert.equal(run.ok, true, run.problem)
})

test('删掉整段整体核对也算改过：回到待批准；重新批准后收下「没有整体核对」并清掉旧批准', async () => {
  const { store, state } = approvedWithVerify()
  const raw = store.read('demo').project
  const cut = raw.replace(
    /\n## 核对\n\n命令：node test\/run\.js\n证明了什么：[^\n]*\n没证明什么：[^\n]*\n/,
    '\n',
  )
  assert.notEqual(cut, raw)
  store.write('demo', { project: cut })

  const changed = state.status('demo').project
  assert.equal(changed.verify, null)
  assert.equal(changed.verifyApproval !== null, true, '旧批准记录还在，说明它曾经批准过整体核对')
  assert.equal(changed.verifyPending, true)
  assert.equal(changed.phase, 'awaiting-approval')
  assert.equal(changed.approved, false)
  assert.equal(changed.decision.kind, 'approve-plan')
  assert.equal(changed.decision.overallCheck, null)
  assert.equal(state.nextPart().ok, false, '重新批准前不能派分')

  const reapproved = state.approvePlan({ by: 'user' })
  assert.equal(reapproved.ok, true, reapproved.problem)
  assert.equal(reapproved.verifyReapproved, true)

  const after = state.status('demo').project
  assert.equal(after.verify, null)
  assert.equal(after.verifyApproval, null)
  assert.equal(after.verifyPending, false)
  assert.equal(after.approved, true)
  assert.equal(after.phase, 'executing')
  assert.doesNotMatch(store.read('demo').project, /整体核对批准/)
  assert.equal(state.nextPart().ok, true, '重新批准后可以继续派分')
})

test('旧整体核对缺声明且计划待批准：批准材料与重批卡都标出旧检查，不冒充已声明', () => {
  const { store, state } = machine()
  assert.equal(
    state.startProject({
      name: 'demo',
      goal: '做点事',
      acceptance: checked(['一条']),
      verify: OVERALL,
    }).ok,
    true,
  )
  assert.equal(state.submitPlan({ parts: ONE_PART }).ok, true)
  // 模拟从 0.8.1 升上来的待批准旧项目：整体核对只有命令，还没批准过。
  store.write('demo', { project: asLegacyOverall(store.read('demo').project) })

  const { project } = state.status('demo')
  assert.equal(project.verifyMissingClaims, true)
  assert.equal(project.verifyPending, false, '还没批准过的计划不适用「批准失效」')
  assert.equal(project.phase, 'awaiting-approval')
  assert.equal(project.decision.kind, 'approve-plan')
  assert.equal(project.decision.overallCheck.missing, true)
  assert.deepEqual(
    project.decision.overallCheck.claims.map((claim) => [claim.label, claim.text]),
    [
      ['证明了什么', '未声明证明范围（旧检查）'],
      ['没证明什么', '未声明证明范围（旧检查）'],
    ],
    '重批卡要照实标旧检查，不能把缺声明说成已声明',
  )

  // 命令 / 工具用的同一份批准材料也标旧检查，并照旧说清「同意 = 收下检查及其声明」。
  const material = formatApprovalMaterial(project.acceptance, { verify: project.verify })
  assert.match(material, /整体核对/)
  assert.match(material, /证明了什么：未声明证明范围（旧检查）/)
  assert.match(material, /没证明什么：未声明证明范围（旧检查）/)
  assert.match(material, /同意计划 = 同意每条检查及其声明/)
  assert.match(formatStatus(project), /整体核对还缺声明/)

  // 批准前先被点名挡住：补写声明后因指纹变化，仍需重新批准计划。
  const refused = state.approvePlan({ by: 'user' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /整体核对还缺声明/)
  assert.match(refused.problem, /证明了什么/)
  assert.match(refused.problem, /没证明什么/)
  assert.equal(state.status('demo').project.approvals.filter((r) => r.kind === 'approved').length, 0)
})

// ── 收尾执行与展示 ─────────────────────────────────────────

test('整体核对通过时，收尾验收才收下，并把真实命令与输出写进证据', async () => {
  const seen = []
  const { state, store } = approvedWithVerify({
    runVerify: (command) => {
      seen.push(command)
      return { ok: true, code: 0, output: '157 passed' }
    },
  })
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1', reason: '对上' }).ok, true)

  const result = state.acceptRun({ summary: '逐条跑过', evidence: ['test：我跑了'] })
  assert.equal(result.ok, true, result.problem)

  assert.deepEqual(seen, ['node test/run.js'], '插件执行的是整体核对的命令字段')
  const record = store.read('demo').acceptanceRun
  assert.match(record, /核对：node test\/run\.js → 退出码 0（插件自己跑的）/)
  assert.match(record, /157 passed/)
})

test('整体核对没通过时，收尾验收直接不算数，并给出真实输出', async () => {
  const { state, store } = approvedWithVerify({
    runVerify: () => ({ ok: false, code: 1, output: '3 tests failed' }),
  })
  await state.dispatchNext()
  state.verifyPart({ part: 'P1', reason: '对上' })

  const result = state.acceptRun({ summary: '我觉得没问题', evidence: ['test：全绿'] })

  assert.equal(result.ok, false)
  assert.match(result.problem, /核对命令没通过/)
  assert.match(result.problem, /3 tests failed/)
  assert.equal(store.read('demo').acceptanceRun ?? '', '', '没通过就不该留下记录')
})

test('整体核对抛错也按没通过处理，不会把验收放过去', async () => {
  const { state } = approvedWithVerify({
    runVerify: () => {
      throw new Error('起不来')
    },
  })
  await state.dispatchNext()
  state.verifyPart({ part: 'P1', reason: '对上' })

  const result = state.acceptRun({ summary: '跑过了', evidence: ['test：全绿'] })

  assert.equal(result.ok, false)
  assert.match(result.problem, /核对命令没通过/)
})

test('没配整体核对时照旧，只收文字证据', async () => {
  const { state } = machine()
  state.startProject({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) })
  state.submitPlan({ parts: ONE_PART })
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1', reason: '对上' }).ok, true)

  const result = state.acceptRun({ summary: '跑过了', evidence: ['test：全绿'] })

  assert.equal(result.ok, true, result.problem)
  const record = state.status().project.acceptanceRun.at(-1)
  assert.equal(
    record.evidence.some((item) => item.includes('插件自己跑的')),
    false,
  )
})

test('批准材料与状态把整体核对的命令与两项声明摊给用户看', () => {
  const { state } = approvedWithVerify()
  const { project } = state.status()

  const material = formatApprovalMaterial(project.acceptance, { verify: project.verify })
  assert.match(material, /整体核对/)
  assert.match(material, /检查：命令 node test\/run\.js/)
  assert.match(material, /证明了什么：node test\/run\.js 退出码 0 且输出 157 passed/)
  assert.match(material, /没证明什么：没验证真实 DSH 里的界面交互/)
  assert.match(material, /同意计划 = 同意每条检查及其声明/)

  const text = formatStatus(project)
  assert.match(text, /整体核对：\n\s+检查：命令 node test\/run\.js/)
  assert.match(text, /证明了什么：node test\/run\.js 退出码 0 且输出 157 passed/)
  assert.match(text, /没证明什么：没验证真实 DSH 里的界面交互/)
})

// ── 整体核对的证据快照、manager_verify 的结果文案 ───────────

/** 把一次真实的验收结果接到 manager_verify 工具上，检查模型看到的那段回话。 */
function verifyToolFor(result) {
  const list = []
  registerTools({
    ctx: { effect: (fn) => fn(), tools: { register: (definition) => list.push(definition) } },
    stateFor: () => ({
      verifyPart: () => result,
      blockReport: () => result.blockReport ?? { ok: false, problem: '现在没有部分处于阻塞或在途' },
    }),
    deps: {
      commandName: 'manager',
      evidenceTypes: ['test'],
      arming: { isArmed: () => true },
      listProjects: async () => [],
      takePendingNotices: async () => [],
    },
  })
  return list.find((item) => item.name === 'manager_verify')
}

const DONE_REPORT = {
  ok: true,
  report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
}
const VERIFY_PART = [
  { title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] },
]

test('manager_verify 工具回话带着每条 AC 的结果与当时声明：通过 / 不通过 / 判断型', async () => {
  // 通过：说清证明了什么、不证明什么，并保留原始明细。
  const passBuilt = approved({
    acceptance: checked(['能登录']),
    parts: VERIFY_PART,
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => DONE_REPORT,
  })
  await passBuilt.state.dispatchNext()
  const passResult = passBuilt.state.verifyPart({ part: 'P1' })
  assert.equal(passResult.verdict, 'accepted')
  const passOut = await verifyToolFor(passResult).execute({ part: 'P1' }, { agent: { id: 's1' } })
  assert.equal(passOut.ok, true)
  assert.match(passOut.text, /部分 P1 验收通过/)
  assert.match(passOut.text, /这次验收的每条结果与当时声明/)
  assert.match(passOut.text, /AC-1 通过/)
  assert.match(passOut.text, /证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）/)
  assert.match(passOut.text, /没证明什么：没有覆盖命令 check 之外的其它行为/)
  assert.match(passOut.text, /明细：命令 check → 退出码 0/)

  // 不通过：说「本次未通过，因此没有证明它」，不能把声明摆成已成立。
  const failBuilt = approved({
    acceptance: checked(['能登录']),
    parts: VERIFY_PART,
    failing: ['check'],
    runChild: async () => DONE_REPORT,
  })
  await failBuilt.state.dispatchNext()
  const failResult = failBuilt.state.verifyPart({ part: 'P1' })
  assert.equal(failResult.verdict, 'returned')
  const failOut = await verifyToolFor(failResult).execute({ part: 'P1' }, { agent: { id: 's2' } })
  assert.match(failOut.text, /部分 P1 验收不通过（AC-1）/)
  assert.match(failOut.text, /AC-1 不通过/)
  assert.match(failOut.text, /本次未通过，因此没有证明它/)
  assert.match(failOut.text, /当时打算证明什么：命令 check 的退出码是 0（本次假执行器固定通过）/)
  assert.match(failOut.text, /没证明什么：没有覆盖命令 check 之外的其它行为/)
  assert.match(failOut.text, /退出码 1（期望 0）/)
  assert.doesNotMatch(failOut.text, /(?:^|\s)证明了什么：/, '失败回话不能把未证明的写成已证明')

  // 连续两次同样失败、被插件判定阻塞时，这一轮的失败明细也带声明快照。
  await failBuilt.state.dispatchNext()
  const blockedResult = failBuilt.state.verifyPart({ part: 'P1' })
  assert.equal(blockedResult.blocked, true)
  const blockedOut = await verifyToolFor({
    ...blockedResult,
    blockReport: failBuilt.state.blockReport({ project: 'demo' }),
  }).execute({ part: 'P1' }, { agent: { id: 's2b' } })
  assert.match(blockedOut.text, /判定阻塞/)
  assert.match(blockedOut.text, /这次没通过的检查与当时声明/)
  assert.match(blockedOut.text, /本次未通过，因此没有证明它/)

  // 判断型：只提示「请你看什么」，不冒充机械通过。
  const judgedBuilt = approved({
    acceptance: judged(['界面好看']),
    parts: VERIFY_PART,
    runChild: async () => DONE_REPORT,
  })
  await judgedBuilt.state.dispatchNext()
  const judgedResult = judgedBuilt.state.verifyPart({ part: 'P1' })
  assert.equal(judgedResult.verdict, 'needs-user-verification')
  const judgedOut = await verifyToolFor(judgedResult).execute(
    { part: 'P1' },
    { agent: { id: 's3' } },
  )
  assert.match(judgedOut.text, /部分 P1 检查全过，等你确认：AC-1/)
  assert.match(judgedOut.text, /AC-1 待你确认/)
  assert.match(judgedOut.text, /请你看什么：请用户亲眼确认「界面好看」是否成立/)
  assert.match(judgedOut.text, /不算机械通过/)
  assert.doesNotMatch(judgedOut.text, /AC-1 通过/)
  assert.doesNotMatch(judgedOut.text, /\[声明\]/)
})

test('收尾记录把整体核对单独写一条，收尾确认卡与状态也摊开它的声明', async () => {
  const { state, store } = approvedWithVerify()
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1', reason: '对上' }).ok, true)

  const result = state.acceptRun({ summary: '逐条跑过', evidence: ['test：我跑了'] })
  assert.equal(result.ok, true, result.problem)

  const raw = store.read('demo').acceptanceRun
  assert.match(raw, /### 整体核对/)
  assert.match(raw, /  - 命令：node test\/run\.js/)
  assert.match(raw, /  - 结果：通过（退出码 0）/)
  assert.ok(raw.includes(`  - 证明了什么：${OVERALL.proves}`))
  assert.ok(raw.includes(`  - 没证明什么：${OVERALL.notProves}`))
  assert.ok(
    raw.includes('[声明] 证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）'),
    'AC 检查的快照也写进收尾记录',
  )

  const { project } = state.status()
  const record = project.acceptanceRun.at(-1)
  assert.deepEqual(record.overall, {
    command: 'node test/run.js',
    ok: true,
    code: 0,
    snapshot: { kind: 'machine', proves: OVERALL.proves, notProves: OVERALL.notProves },
  })
  assert.deepEqual(record.checks.map((item) => item.id), ['AC-1'], '整体核对不冒充 AC 检查')

  assert.equal(project.decision.kind, 'confirm-acceptance')
  assert.equal(project.decision.overall.id, '整体核对')
  assert.equal(project.decision.overall.command, 'node test/run.js')
  assert.deepEqual(
    project.decision.overall.claims.map((claim) => [claim.label, claim.text]),
    [
      ['证明了什么', OVERALL.proves],
      ['没证明什么', OVERALL.notProves],
    ],
  )
  assert.equal(
    project.decision.checks[0].claims[0].text,
    '命令 check 的退出码是 0（本次假执行器固定通过）',
  )
  assert.deepEqual(project.acceptanceStage.overall, project.decision.overall)
  assert.deepEqual(project.acceptanceStage.checks, project.decision.checks)

  const text = formatStatus(project)
  assert.match(text, /最近一次收尾验收重跑的检查与当时声明/)
  assert.match(text, /整体核对（项目级命令检查，不占 AC 编号）/)
  assert.ok(text.includes(`证明了什么：${OVERALL.proves}`))
  assert.ok(text.includes(`没证明什么：${OVERALL.notProves}`))
})
