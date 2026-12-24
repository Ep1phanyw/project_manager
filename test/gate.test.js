/**
 * 五处入口的「前置闸门」到底查什么、按什么顺序查 —— 逐字钉死。
 *
 * 这是 characterization test，不是 TDD：下面的字符串是从
 * lib/project-state.js 里逐字抄出来的现有输出，不是我们想要的输出。
 * 以后只搬代码的重构应当让这个文件原样通过；它过不去，就说明行为变了。
 *
 * 每个 test 是一张表，一行一种坏状态。期望值全部硬编码、不用正则 ——
 * 「理由的措辞」本身也是被钉住的行为之一。
 *
 * 「不该查」的单元格是最值钱的部分：它断言调用越过了那道并不存在的检查，
 * 落到下一道真正失败的条件上。这钉住的是每个入口各自的子集，不是共用的一份。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createProjectState } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'
import { REVIEW, asLegacyProject, manualClock, world, writeRecords } from './world.js'
import { checked, judged, OVERALL } from './fixtures.js'

const AT = '2026-11-23T06:00:00.000Z'
const CONTRACT_FILE = 'test/login.test.js'
const CONTRACT_HASH = 'a1b2c3d4e5f60718'
const CONTRACT_EDITED = '0f1e2d3c4b5a6978'

const DONE = {
  ok: true,
  report: { status: 'done', summary: '做完了', evidence: ['test：check 通过'], review: REVIEW },
}

const ONE_PART = [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }]
const TWO_PARTS = [
  { title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] },
  { title: '乙', dependsOn: ['P1'], files: ['b.js'], evidence: 'test', covers: ['AC-1'] },
]

// ---- 被钉死的理由原文（摘自 lib/project-state.js，一字不改） ----

const RECORDS_UNREADABLE =
  '部分记录读不懂，先修好 parts.md 再操作：部分记录里有一行认不出来：「这一行谁也认不出来」'
// 注意：审批解析器报的是原始 markdown 行，连「- 」这个列表符号一起引用。
const APPROVALS_UNREADABLE =
  '审批记录读不懂，无法确认计划是否批准：审批记录里有一行认不出来：「- 这一行看不懂」'
const PLAN_UNREADABLE = '计划读不出来：计划里有一行认不出来：「这不是字段行」'
const ACCEPTANCE_EDITED = '验收标准在这次批准之后被改过：重新批准才算数'
const CONTRACT_CHANGED = `验收依据被改过（${CONTRACT_FILE}）：先 /manager contract 重新确认，再继续验收`
const NOT_APPROVED = '计划尚未批准；先用 /manager approve 批准'
const NOT_APPROVED_OR_RETURNED = '计划尚未批准或已退回；先用 /manager approve 批准'
const PHASE_ACCEPTANCE =
  '所有部分都验收通过了。下一步不是派分，而是真的跑一遍项目验收标准，用 manager_accept 记录结果，等用户点头。'
const NO_PLAN = '还没有计划；先提交一份计划'
const PART_MISSING = '计划里没有部分「P1」'
const REQUEST_BLOCK_NEEDS_DETAIL = '请求阻塞要说清：缺什么、或者为什么现有验收标准做不到'
const PART_RUNNING = '部分 P1「甲」正在派分中：等它回报'
const PART_INTERRUPTED = '部分 P1「甲」上一次派分断在半路：用 /manager resolve [说明] 解除之后再派'

/** 收尾验收前面剩下几个部分没验。 */
const partsLeft = (count) => `还有 ${count} 个部分没验收通过，现在做收尾验收不算数`

/** 一份「已经批准」的项目：单部分、命令检查能过。 */
function scenario({ parts = ONE_PART, protectedFiles = [], processId = 'pid-1', plan = true } = {}) {
  const files = { [CONTRACT_FILE]: CONTRACT_HASH }
  const store = memoryStore()
  const state = world({
    store,
    processId,
    runChild: async () => DONE,
    // 只有契约用例需要它；没有契约的项目不会调到这里。
    fileHash: (path) => files[path] ?? null,
  }).state

  state.startProject({
    name: 'demo',
    goal: '把登录做出来',
    acceptance: checked(['能登录']),
    protectedFiles,
  })

  if (plan) {
    state.submitPlan({ parts })
    state.approvePlan({ by: 'user' })
  }

  return { store, state, files }
}

// ---- 把盘上的状态弄坏（手法抄自既有测试，断言不抄） ----

function breakRecords(store) {
  store.write('demo', { parts: '这一行谁也认不出来\n' })
}

function breakApprovals(store) {
  const { project } = store.read('demo')
  store.write('demo', { project: project.replace(/^- \S+ 批准$/m, '- 这一行看不懂') })
}

function breakPlan(store) {
  store.write('demo', { plan: '# 计划\n\n## [P1] 甲\n\n这不是字段行\n' })
}

function editAcceptance(store) {
  store.write('demo', {
    acceptance: '# 验收标准\n\n## [AC-1] 能登录（改过了）\n\n- 检查：判断型\n',
  })
}

/** 重新提交同一份计划：审批历史最后一条变成「更新」，approved 变 false。 */
function unapprove(state, parts = ONE_PART) {
  const result = state.submitPlan({ parts })
  assert.equal(result.ok, true, result.problem)
}

function changeContract(files) {
  files[CONTRACT_FILE] = CONTRACT_EDITED
}

function putInFlight(store, pid) {
  store.write('demo', {
    parts: [
      '# 部分记录',
      '',
      `## [P1] 第 1 次 · ${AT}`,
      '',
      '- 状态：running',
      `- 实例：${pid}`,
      '',
    ].join('\n'),
  })
}

/** 每张表都靠它跑：一行一个坏状态，断言 ok=false 且理由逐字相等。 */
async function runCells(cells) {
  for (const cell of cells) {
    const { store, state, files } = scenario(cell.options)
    cell.arrange?.({ store, state, files })
    const result = await cell.run({ store, state, files })
    assert.equal(result.ok, false, cell.why)
    assert.equal(result.problem, cell.problem, cell.why)
  }
}

test('派分闸门：八种坏状态 + 两个在飞分支各自给出固定理由', async () => {
  await runCells([
    {
      why: '部分记录读不懂',
      arrange: ({ store }) => breakRecords(store),
      run: ({ state }) => state.nextPart(),
      problem: RECORDS_UNREADABLE,
    },
    {
      why: '审批记录读不懂',
      arrange: ({ store }) => breakApprovals(store),
      run: ({ state }) => state.nextPart(),
      problem: APPROVALS_UNREADABLE,
    },
    {
      why: '计划读不出来',
      arrange: ({ store }) => breakPlan(store),
      run: ({ state }) => state.nextPart(),
      problem: PLAN_UNREADABLE,
    },
    {
      why: '批准之后验收标准被改过',
      arrange: ({ store }) => editAcceptance(store),
      run: ({ state }) => state.nextPart(),
      problem: ACCEPTANCE_EDITED,
    },
    {
      why: '契约文件被改过',
      options: { protectedFiles: [CONTRACT_FILE] },
      arrange: ({ files }) => changeContract(files),
      run: ({ state }) => state.nextPart(),
      problem: CONTRACT_CHANGED,
    },
    {
      why: '计划尚未批准',
      arrange: ({ state }) => unapprove(state),
      run: ({ state }) => state.nextPart(),
      problem: NOT_APPROVED,
    },
    {
      why: '所有部分都验收过了（阶段读作 acceptance）',
      run: async ({ state }) => {
        await state.dispatchNext()
        assert.equal(state.verifyPart({ part: 'P1' }).ok, true)
        return state.nextPart()
      },
      problem: PHASE_ACCEPTANCE,
    },
    {
      why: '还没有计划',
      options: { plan: false },
      run: ({ state }) => state.nextPart(),
      problem: NO_PLAN,
    },
    {
      // 这一格专门钉顺序：dispatchGate 先查 acceptanceProblem，再查批准/阶段。
      why: '验收标准改过 + 计划未批准同时成立时，验收标准的理由先出',
      arrange: ({ store, state }) => {
        unapprove(state)
        editAcceptance(store)
      },
      run: ({ state }) => state.nextPart(),
      problem: ACCEPTANCE_EDITED,
    },
    {
      why: '有部分正在派分中',
      arrange: ({ store }) => putInFlight(store, 'pid-1'),
      run: ({ state }) => state.nextPart(),
      problem: PART_RUNNING,
    },
    {
      why: '上一次派分断在半路',
      options: { processId: 'pid-2' },
      arrange: ({ store }) => putInFlight(store, 'pid-1（上一个进程）'),
      run: ({ state }) => state.nextPart(),
      problem: PART_INTERRUPTED,
    },
  ])
})

test('验收闸门：部分记录/批准/计划/验收标准/契约各有固定理由', async () => {
  await runCells([
    {
      why: '部分记录读不懂',
      arrange: ({ store }) => breakRecords(store),
      run: ({ state }) => state.verifyPart({ part: 'P1' }),
      problem: RECORDS_UNREADABLE,
    },
    {
      // approvalProblem 不单独报：坏审批让 approved 变 false，落到批准这道闸。
      why: '审批记录读不懂（不走「审批记录读不懂」那条消息）',
      arrange: ({ store }) => breakApprovals(store),
      run: ({ state }) => state.verifyPart({ part: 'P1' }),
      problem: NOT_APPROVED_OR_RETURNED,
    },
    {
      // planProblem 不在验收前置里：计划读不出来只会让 parts 为空。
      why: '计划读不出来（不查 planProblem，落到「计划里没有部分」）',
      arrange: ({ store }) => breakPlan(store),
      run: ({ state }) => state.verifyPart({ part: 'P1' }),
      problem: PART_MISSING,
    },
    {
      why: '批准之后验收标准被改过',
      arrange: ({ store }) => editAcceptance(store),
      run: ({ state }) => state.verifyPart({ part: 'P1' }),
      problem: ACCEPTANCE_EDITED,
    },
    {
      why: '契约文件被改过',
      options: { protectedFiles: [CONTRACT_FILE] },
      arrange: ({ files }) => changeContract(files),
      run: ({ state }) => state.verifyPart({ part: 'P1' }),
      problem: CONTRACT_CHANGED,
    },
    {
      why: '计划尚未批准',
      arrange: ({ state }) => unapprove(state),
      run: ({ state }) => state.verifyPart({ part: 'P1' }),
      problem: NOT_APPROVED_OR_RETURNED,
    },
    {
      // 这一格专门钉顺序：verifyPart 先查批准/阶段，再查 acceptanceProblem。
      why: '验收标准改过 + 计划未批准同时成立时，批准的理由先出',
      arrange: ({ store, state }) => {
        unapprove(state)
        editAcceptance(store)
      },
      run: ({ state }) => state.verifyPart({ part: 'P1' }),
      problem: NOT_APPROVED_OR_RETURNED,
    },
  ])
})

test('报阻塞闸门：不查契约文件，别的四道各有固定理由', async () => {
  await runCells([
    {
      why: '部分记录读不懂',
      arrange: ({ store }) => breakRecords(store),
      run: ({ state }) => state.requestBlock({ part: 'P1', condition: 'missing-user-input' }),
      problem: RECORDS_UNREADABLE,
    },
    {
      why: '审批记录读不懂（approved 变 false）',
      arrange: ({ store }) => breakApprovals(store),
      run: ({ state }) => state.requestBlock({ part: 'P1', condition: 'missing-user-input' }),
      problem: NOT_APPROVED_OR_RETURNED,
    },
    {
      why: '批准之后验收标准被改过',
      arrange: ({ store }) => editAcceptance(store),
      run: ({ state }) => state.requestBlock({ part: 'P1', condition: 'missing-user-input' }),
      problem: ACCEPTANCE_EDITED,
    },
    {
      // 这一格是「必须不查」：契约被改过也放行，落到「说明没写」。
      why: '契约文件被改过（不查契约，落到「请求阻塞要说清」）',
      options: { protectedFiles: [CONTRACT_FILE] },
      arrange: ({ files }) => changeContract(files),
      run: ({ state }) => state.requestBlock({ part: 'P1', condition: 'missing-user-input' }),
      problem: REQUEST_BLOCK_NEEDS_DETAIL,
    },
    {
      why: '计划尚未批准',
      arrange: ({ state }) => unapprove(state),
      run: ({ state }) => state.requestBlock({ part: 'P1', condition: 'missing-user-input' }),
      problem: NOT_APPROVED_OR_RETURNED,
    },
    {
      // 这一格专门钉顺序：requestBlock 先查批准/阶段，再查 acceptanceProblem。
      why: '验收标准改过 + 计划未批准同时成立时，批准的理由先出',
      arrange: ({ store, state }) => {
        unapprove(state)
        editAcceptance(store)
      },
      run: ({ state }) => state.requestBlock({ part: 'P1', condition: 'missing-user-input' }),
      problem: NOT_APPROVED_OR_RETURNED,
    },
  ])
})

test('确认闸门：部分记录/批准/验收标准/契约各有固定理由', async () => {
  await runCells([
    {
      why: '部分记录读不懂',
      arrange: ({ store }) => breakRecords(store),
      run: ({ state }) => state.confirmPart({ by: 'user' }),
      problem: RECORDS_UNREADABLE,
    },
    {
      why: '审批记录读不懂（approved 变 false）',
      arrange: ({ store }) => breakApprovals(store),
      run: ({ state }) => state.confirmPart({ by: 'user' }),
      problem: NOT_APPROVED_OR_RETURNED,
    },
    {
      why: '批准之后验收标准被改过',
      arrange: ({ store }) => editAcceptance(store),
      run: ({ state }) => state.confirmPart({ by: 'user' }),
      problem: ACCEPTANCE_EDITED,
    },
    {
      why: '契约文件被改过',
      options: { protectedFiles: [CONTRACT_FILE] },
      arrange: ({ files }) => changeContract(files),
      run: ({ state }) => state.confirmPart({ by: 'user' }),
      problem: CONTRACT_CHANGED,
    },
    {
      why: '计划尚未批准',
      arrange: ({ state }) => unapprove(state),
      run: ({ state }) => state.confirmPart({ by: 'user' }),
      problem: NOT_APPROVED_OR_RETURNED,
    },
    {
      // 这一格专门钉顺序：decideConfirmation 先查批准/阶段，再查 acceptanceProblem。
      why: '验收标准改过 + 计划未批准同时成立时，批准的理由先出',
      arrange: ({ store, state }) => {
        unapprove(state)
        editAcceptance(store)
      },
      run: ({ state }) => state.confirmPart({ by: 'user' }),
      problem: NOT_APPROVED_OR_RETURNED,
    },
  ])
})

test('逐部分确认：多个待确认不是坏状态，而是要求指名；带编号只动那一个', () => {
  const { store, state } = scenario({ parts: TWO_PARTS })
  // 手写台账用共享的 writeRecords：格式只有 test/world.js:134 一份。
  writeRecords(store, [
    { partId: 'P1', status: 'needs-user-verification', summary: '甲好了' },
    { partId: 'P2', status: 'needs-user-verification', summary: '乙好了' },
  ])

  // 不带编号：仍然拒绝，但理由从「记录坏了」换成「列出编号、要求指名」。
  const unnamed = state.confirmPart({ by: 'user' })
  assert.equal(unnamed.ok, false)
  assert.equal(
    unnamed.problem,
    '有多个部分同时等你确认（P1、P2）：请带上编号一次处理一个，例如 /manager confirm P1 或 /manager decline P1 <理由>',
  )

  // 带编号：只动指名的那个，闸门其余照旧。
  assert.equal(state.confirmPart({ by: 'user', part: 'P2' }).ok, true)
  const after = state.status().project
  assert.equal(after.partStatus.P2, 'confirmed')
  assert.equal(after.partStatus.P1, 'needs-user-verification')
  assert.equal(after.decision.partId, 'P1')

  // 打回的理由照旧必填；不存在的编号明确说没有这个部分。
  assert.match(state.declinePart({ by: 'user', part: 'P1' }).problem, /打回要给理由/)
  assert.equal(state.confirmPart({ by: 'user', part: 'P9' }).problem, PART_MISSING.replace('P1', 'P9'))
})

test('收尾验收闸门：不查部分记录、不查批准，验收标准先于契约', async () => {
  await runCells([
    {
      // 这一格是「必须不查」：记录读不懂也放行，落到「还有几个部分没验收」。
      why: '部分记录读不懂（不查记录，落到「还有几个部分没验收」）',
      arrange: ({ store }) => breakRecords(store),
      run: ({ state }) => state.acceptRun({ summary: 'x', evidence: ['test：ok'] }),
      problem: partsLeft(1),
    },
    {
      why: '批准之后验收标准被改过',
      arrange: ({ store }) => editAcceptance(store),
      run: ({ state }) => state.acceptRun({ summary: 'x', evidence: ['test：ok'] }),
      problem: ACCEPTANCE_EDITED,
    },
    {
      why: '契约文件被改过',
      options: { protectedFiles: [CONTRACT_FILE] },
      arrange: ({ files }) => changeContract(files),
      run: ({ state }) => state.acceptRun({ summary: 'x', evidence: ['test：ok'] }),
      problem: CONTRACT_CHANGED,
    },
    {
      // 这一格是「必须不查」：没批准也放行，落到「还有几个部分没验收」。
      // P1 已验收通过；重提计划让 approved 变 false，同时 P2 还没做。
      why: '计划尚未批准（不查批准，落到「还有几个部分没验收」）',
      options: { parts: TWO_PARTS },
      run: async ({ state }) => {
        await state.dispatchNext()
        assert.equal(state.verifyPart({ part: 'P1' }).ok, true)
        unapprove(state, TWO_PARTS)
        return state.acceptRun({ summary: 'x', evidence: ['test：ok'] })
      },
      problem: partsLeft(1),
    },
    {
      // 这一格专门钉顺序：acceptRun 先查 acceptanceProblem，再查契约。
      why: '验收标准改过 + 契约文件被改过同时成立时，验收标准的理由先出',
      options: { protectedFiles: [CONTRACT_FILE] },
      arrange: ({ store, files }) => {
        editAcceptance(store)
        changeContract(files)
      },
      run: ({ state }) => state.acceptRun({ summary: 'x', evidence: ['test：ok'] }),
      problem: ACCEPTANCE_EDITED,
    },
  ])
})

test('整体核对闸门：改过要求重新批准计划；旧检查缺声明只挡验收 / 收尾 / 重批，不挡派分', async () => {
  const stale =
    '整体核对在这次批准之后被改过，当前计划批准已失效：先用 /manager approve 重新批准计划'
  const missing =
    '整体核对还缺声明「证明了什么」「没证明什么」：先在 project.md 的「## 核对」里补写，再用 /manager approve 重新批准计划'

  // 一、已批准后改了整体核对的声明：派分 / 验收 / 收尾 / 单条批准 / 收尾确认全部停住。
  const store = memoryStore()
  const state = world({ store }).state
  state.startProject({
    name: 'demo',
    goal: '把登录做出来',
    acceptance: checked(['能登录']),
    verify: OVERALL,
  })
  state.submitPlan({ parts: ONE_PART })
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)
  store.write('demo', {
    project: store
      .read('demo')
      .project.replace(
        '证明了什么：命令 check 跑过且退出码为 0',
        '证明了什么：命令 check 跑过，退出码 0 且输出里有通过',
      ),
  })

  assert.equal(state.nextPart().problem, stale)
  assert.equal((await state.dispatchAll()).problem, stale)
  assert.equal(state.verifyPart({ part: 'P1' }).problem, stale)
  assert.equal(state.acceptRun({ summary: 'x', evidence: ['test：ok'] }).problem, stale)
  assert.equal(state.approveCriteria({ by: 'user' }).problem, stale)
  assert.equal(state.acceptProject({ by: 'user' }).problem, stale)

  // 二、旧项目只有命令的整体核对：可看、可派分；要验收 / 收尾 / 单条批准 / 重批先补声明。
  const legacyStore = memoryStore()
  const legacy = world({ store: legacyStore }).state
  legacy.startProject({
    name: 'demo',
    goal: '把登录做出来',
    acceptance: checked(['能登录']),
    verify: OVERALL,
  })
  legacy.submitPlan({ parts: ONE_PART })
  assert.equal(legacy.approvePlan({ by: 'user' }).ok, true)
  legacyStore.write('demo', {
    project: legacyStore
      .read('demo')
      .project.replace(/^整体核对批准：.*\n/m, '')
      .replace(/^证明了什么：.*\n/m, '')
      .replace(/^没证明什么：.*\n/m, ''),
  })

  assert.equal(legacy.nextPart().ok, true, '已批准计划下的派分不被缺声明额外拦截')
  assert.equal(legacy.verifyPart({ part: 'P1' }).problem, missing)
  assert.equal(legacy.acceptRun({ summary: 'x', evidence: ['test：ok'] }).problem, missing)
  assert.equal(legacy.approveCriteria({ by: 'user' }).problem, missing)
  assert.equal(legacy.approvePlan({ by: 'user' }).problem, missing)
})

test('旧项目 AC 缺声明闸门：已批准计划照常派分；验收 / 收尾 / 计划批准 / 单条批准都点名挡住且不写盘', async () => {
  const clock = manualClock()
  const { store, state } = world({ now: clock.now, runChild: async () => DONE })
  state.startProject({ name: 'demo', goal: '把登录做出来', acceptance: checked(['能登录']) })
  state.submitPlan({ parts: ONE_PART })
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)

  // 升级后的旧项目：验收标准没有声明，批准指纹仍是按旧检查算的那一把，格式不变。
  asLegacyProject(store, 'demo', { standard: true, overall: false })
  const legacy = state.status('demo').project
  assert.equal(legacy.legacy, false)
  assert.equal(legacy.formatVersion, 2)
  assert.deepEqual(legacy.missingClaims, ['AC-1'])
  assert.deepEqual(legacy.pendingCriteria, [])
  assert.equal(legacy.approved, true)

  // 查看与已批准计划下的派分不受这条额外拦截。
  assert.equal(state.status('demo').ok, true)
  assert.equal((await state.dispatchNext()).ok, true)

  const before = JSON.stringify(store.read('demo'))
  for (const [what, result] of [
    ['verifyPart', state.verifyPart({ part: 'P1' })],
    ['acceptRun', state.acceptRun({ summary: '逐条跑过', evidence: ['test：check 通过'] })],
    ['acceptProject', state.acceptProject({ by: 'user' })],
    ['approvePlan', state.approvePlan({ by: 'user' })],
    ['approveCriteria', state.approveCriteria({ by: 'user' })],
    ['approveCriteria AC-1', state.approveCriteria({ by: 'user', ids: ['AC-1'] })],
  ]) {
    assert.equal(result.ok, false, what)
    assert.match(result.problem, /缺声明/, what)
    assert.match(result.problem, /AC-1/, what)
    assert.match(result.problem, /证明了什么/, what)
    assert.match(result.problem, /没证明什么/, what)
    assert.match(result.problem, /approve-criteria/, what)
    assert.match(result.problem, /approve/, what)
  }
  assert.equal(JSON.stringify(store.read('demo')), before, '被拒时一字不写')
  assert.match(
    state.verifyPart({ part: 'P1' }).problem,
    /计划已批准过的，再用 \/manager approve-criteria 逐条批准这些检查/,
    '已批准计划上的旧检查走单条批准路径',
  )

  // 补写声明后才可以逐条批准；收下后按旧检查通过（或已回报）的部分转「需重验」。
  clock.tick()
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '- 允许空输出：是\n',
        '- 允许空输出：是\n- 证明了什么：命令 check 退出码为 0\n- 没证明什么：没覆盖命令 check 之外的行为\n',
      ),
  })
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)
  const after = state.status('demo').project
  assert.deepEqual(after.missingClaims, [])
  assert.deepEqual(after.pendingCriteria, [])
  assert.equal(after.checkApprovals[0].chg, clock.at)

  // 待批准的旧计划：批准计划前先点名缺声明；补写后直接 approve，计划一次收下声明与检查指纹。
  const pendingStore = memoryStore()
  const pending = world({ store: pendingStore, runChild: async () => DONE }).state
  pending.startProject({ name: 'demo', goal: '把登录做出来', acceptance: checked(['能登录']) })
  pending.submitPlan({ parts: ONE_PART })
  asLegacyProject(pendingStore, 'demo', { standard: false, overall: false })
  const pendingBefore = JSON.stringify(pendingStore.read('demo'))
  const refused = pending.approvePlan({ by: 'user' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /缺声明/)
  assert.match(refused.problem, /AC-1/)
  assert.match(refused.problem, /补写后直接 \/manager approve 批准计划/)
  assert.equal(JSON.stringify(pendingStore.read('demo')), pendingBefore)
  assert.match(pending.approveCriteria({ by: 'user' }).problem, /缺声明/)
  pendingStore.write('demo', {
    acceptance: pendingStore
      .read('demo')
      .acceptance.replace(
        '- 允许空输出：是\n',
        '- 允许空输出：是\n- 证明了什么：命令 check 退出码为 0\n- 没证明什么：没覆盖命令 check 之外的行为\n',
      ),
  })
  const approvedPlan = pending.approvePlan({ by: 'user' })
  assert.equal(approvedPlan.ok, true, approvedPlan.problem)
  assert.equal(pending.status('demo').project.checkApprovals.length, 1)

  // 整体核对改过待重批、同时 AC 还缺声明：重批计划先点名 AC 缺声明；
  // 补写后重批只重钉整体核对，仍待批准的 AC 检查留待逐条批准。
  const overallStore = memoryStore()
  const withOverall = world({
    store: overallStore,
    runChild: async () => DONE,
    runVerify: () => ({ ok: true, code: 0, output: 'ok' }),
  }).state
  withOverall.startProject({
    name: 'demo',
    goal: '把登录做出来',
    acceptance: checked(['能登录']),
    verify: OVERALL,
  })
  withOverall.submitPlan({ parts: ONE_PART })
  assert.equal(withOverall.approvePlan({ by: 'user' }).ok, true)
  asLegacyProject(overallStore, 'demo', { standard: true, overall: true })
  overallStore.write('demo', {
    project: overallStore
      .read('demo')
      .project.replace(
        '命令：check\n',
        `命令：check\n证明了什么：${OVERALL.proves}\n没证明什么：${OVERALL.notProves}\n`,
      ),
  })
  assert.equal(withOverall.status('demo').project.verifyPending, true)
  const blockedByCriteria = withOverall.approvePlan({ by: 'user' })
  assert.equal(blockedByCriteria.ok, false)
  assert.match(blockedByCriteria.problem, /AC-1/)
  assert.match(blockedByCriteria.problem, /缺声明/)
  assert.match(blockedByCriteria.problem, /先补写声明，再用 \/manager approve 重新批准计划/)
  assert.match(blockedByCriteria.problem, /再用 \/manager approve-criteria 逐条批准/)
  assert.doesNotMatch(blockedByCriteria.problem, /补写后直接/, '整体核对待重批时不能建议直接批准计划')
  // 单条批准也被同一道闸门挡住，并且给出同样的先后顺序（先重批计划，再逐条批准）。
  const criteriaBlocked = withOverall.approveCriteria({ by: 'user', ids: ['AC-1'] })
  assert.equal(criteriaBlocked.ok, false)
  assert.match(criteriaBlocked.problem, /AC-1/)
  assert.match(criteriaBlocked.problem, /重新批准计划/)
  assert.match(criteriaBlocked.problem, /approve-criteria/)
  overallStore.write('demo', {
    acceptance: overallStore
      .read('demo')
      .acceptance.replace(
        '- 允许空输出：是\n',
        '- 允许空输出：是\n- 证明了什么：命令 check 退出码为 0\n- 没证明什么：没覆盖命令 check 之外的行为\n',
      ),
  })
  const reapproved = withOverall.approvePlan({ by: 'user' })
  assert.equal(reapproved.ok, true, reapproved.problem)
  assert.equal(reapproved.verifyReapproved, true)
  const afterReapprove = withOverall.status('demo').project
  assert.equal(afterReapprove.verifyPending, false)
  assert.deepEqual(afterReapprove.pendingCriteria, ['AC-1'])
})

test('改检查 / 声明并重批后：旧待确认部分与旧收尾结果都拒绝确认，文案点名原因与出路', async () => {
  // ── 待确认的部分 ───────────────────────────────────────────
  const clock = manualClock()
  const { store, state } = world({ now: clock.now, runChild: async () => DONE })
  state.startProject({
    name: 'demo',
    goal: '把登录做出来',
    acceptance: judged(['界面好看']),
  })
  state.submitPlan({ parts: ONE_PART })
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')

  // 改了声明却没批准：旧材料不能先点头，新声明也不能提前参与判定。
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '- 请你看什么：请用户亲眼确认「界面好看」是否成立',
        '- 请你看什么：请用户亲眼确认「界面好看」且重点突出',
      ),
  })
  assert.equal(
    state.confirmPart({ by: 'user', part: 'P1' }).problem,
    '部分 P1 覆盖的标准检查还没批准：AC-1 —— 先用 /manager approve-criteria 批准，再重新验收它',
  )

  clock.tick()
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)
  assert.equal(
    state.confirmPart({ by: 'user', part: 'P1' }).problem,
    '部分 P1 的旧待确认结果已作废：它覆盖的检查或声明后来改过并重新批准了，不能再按旧材料确认；请重新派分并验收它',
  )
  assert.equal(
    state.declinePart({ by: 'user', part: 'P1', reason: '不行' }).problem,
    '部分 P1 的旧待确认结果已作废：它覆盖的检查或声明后来改过并重新批准了，不能再按旧材料打回；请重新派分并验收它',
  )

  // ── 待确认的收尾验收 ───────────────────────────────────────
  const clock2 = manualClock()
  const built = world({ now: clock2.now, runChild: async () => DONE })
  built.state.startProject({
    name: 'demo',
    goal: '把登录做出来',
    acceptance: checked(['能登录']),
    verify: OVERALL,
  })
  built.state.submitPlan({ parts: ONE_PART })
  assert.equal(built.state.approvePlan({ by: 'user' }).ok, true)
  await built.state.dispatchNext()
  assert.equal(built.state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  assert.equal(
    built.state.acceptRun({ summary: '逐条跑过', evidence: ['test：全绿'] }).ok,
    true,
  )

  // 改了 AC 声明却没批准：旧收尾结果也不能先点头。
  built.store.write('demo', {
    acceptance: built.store
      .read('demo')
      .acceptance.replace(
        '- 证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）',
        '- 证明了什么：命令 check 的退出码是 0，且输出里有通过字样',
      ),
  })
  assert.equal(
    built.state.acceptProject({ by: 'user' }).problem,
    '这些标准的检查还没批准：AC-1 —— 先 /manager approve-criteria 批准，再重新跑收尾验收',
  )

  clock2.tick()
  assert.equal(built.state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)
  assert.equal(
    built.state.acceptProject({ by: 'user' }).problem,
    '上一轮收尾验收的旧结果已作废：那次重跑之后有检查或声明改过并重新批准了（或计划被重新批准），旧结果不能再确认；先重新验收受影响的部分，再用 manager_accept 重新跑一遍收尾验收',
  )
})
