import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createProjectState } from '../lib/project-state.js'
import { formatStatus } from '../lib/format.js'
import { projectDetail } from '../lib/panel-data.js'
import { memoryStore } from './memory-store.js'
import {
  REVIEW,
  approved,
  asLegacyProject,
  manualClock,
  stripSnapshotLines,
  world,
} from './world.js'

const AT = '2026-11-23T06:00:00.000Z'

const REPORT = {
  ok: true,
  report: { status: 'done', summary: '做完了', evidence: ['test：node --test 全绿'], review: REVIEW },
}

function machine(store = memoryStore()) {
  return world({ store, runChild: async () => REPORT }).state
}

const COMMAND = {
  text: '测试全绿',
  check: {
    kind: 'command',
    command: 'node --test',
    expectExit: 0,
    allowEmptyOutput: true,
    proves: '命令 node --test 跑完且退出码为 0',
    notProves: '没有证明测试没覆盖到的行为',
  },
}
const ARTIFACT = {
  text: '产物在',
  check: {
    kind: 'artifact',
    path: 'dist/app.js',
    proves: 'dist/app.js 这个产物存在',
    notProves: '没有证明产物能正常运行',
  },
}
const JUDGED = {
  text: '界面好看',
  check: { kind: 'judgement', lookFor: '打开界面亲眼看布局与文案是否顺眼' },
}

function start(state, acceptance) {
  return state.startProject({ name: 'demo', goal: '把登录做出来', acceptance })
}

test('启动项目时每条标准带一个检查：命令、产物、判断型都落盘且读得回来', () => {
  const store = memoryStore()
  const state = machine(store)

  assert.equal(start(state, [COMMAND, ARTIFACT, JUDGED]).ok, true)

  const { project } = state.status('demo')
  assert.deepEqual(
    project.acceptance.map((item) => [item.id, item.text, item.check.kind]),
    [
      ['AC-1', '测试全绿', 'command'],
      ['AC-2', '产物在', 'artifact'],
      ['AC-3', '界面好看', 'judgement'],
    ],
  )
  assert.equal(project.acceptance[0].check.command, 'node --test')
  assert.equal(project.acceptance[0].check.expectExit, 0)
  assert.equal(project.acceptance[1].check.path, 'dist/app.js')
})

test('标准既没有检查、也没标判断型时，启动被拒绝并点名是哪一条', () => {
  const state = machine()

  const result = start(state, [{ text: '测试全绿' }])
  assert.equal(result.ok, false)
  assert.match(result.problem, /测试全绿/)
  assert.match(result.problem, /检查|判断型/)
})

test('检查类型不认识、命令为空时启动被拒绝', () => {
  const state = machine()

  const wrongKind = start(state, [{ text: '一条', check: { kind: '浮云' } }])
  assert.equal(wrongKind.ok, false)
  assert.match(wrongKind.problem, /检查/)

  const emptyCommand = start(state, [
    { text: '一条', check: { kind: 'command', command: '   ' } },
  ])
  assert.equal(emptyCommand.ok, false)
  assert.match(emptyCommand.problem, /命令/)
})

test('判断型标准没有可执行的命令，不会被当成命令检查', () => {
  const state = machine()
  assert.equal(start(state, [JUDGED]).ok, true)

  const { project } = state.status('demo')
  assert.equal(project.acceptance[0].check.kind, 'judgement')
  assert.equal(project.acceptance[0].check.command, undefined)
})

test('改掉某条标准的检查：这一条待批准，派分被挡，单独批准就能继续', () => {
  const store = memoryStore()
  const state = machine(store)
  start(state, [COMMAND])

  state.submitPlan({ parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }] })
  state.approvePlan({ by: 'user' })

  // 只把检查命令换掉，标准的文字没动。
  store.write('demo', {
    acceptance: [
      '# 验收标准',
      '',
      '## [AC-1] 测试全绿',
      '',
      '- 检查：命令 npm run lint',
      '- 期望退出码：0',
      '- 允许空输出：是',
      '- 证明了什么：npm run lint 跑完且退出码为 0',
      '- 没证明什么：没有覆盖 lint 之外的运行行为',
      '',
    ].join('\n'),
  })

  const next = state.nextPart()
  assert.equal(next.ok, false)
  assert.match(next.problem, /还没批准/)
  assert.match(next.problem, /approve-criteria/)

  // 单独批这一条，不退回待批准，也不用重批整份计划。
  const approved = state.approveCriteria({ by: 'user' })
  assert.equal(approved.ok, true)
  assert.deepEqual(approved.ids, ['AC-1'])
  assert.equal(state.nextPart().ok, true)
})

test('文件里重排标准不改变身份，也不改变指纹', () => {
  const store = memoryStore()
  const state = machine(store)
  start(state, [COMMAND, JUDGED])

  state.submitPlan({
    parts: [
      { title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] },
    ],
  })
  state.approvePlan({ by: 'user' })

  // 用户把两条标准换了个位置：编号跟着走，标准本身没变。
  store.write('demo', {
    acceptance: [
      '# 验收标准',
      '',
      '## [AC-2] 界面好看',
      '',
      '- 检查：判断型',
      '- 请你看什么：打开界面亲眼看布局与文案是否顺眼',
      '',
      '## [AC-1] 测试全绿',
      '',
      '- 检查：命令 node --test',
      '- 期望退出码：0',
      '- 允许空输出：是',
      '- 证明了什么：命令 node --test 跑完且退出码为 0',
      '- 没证明什么：没有证明测试没覆盖到的行为',
      '',
    ].join('\n'),
  })

  const { project } = state.status('demo')
  assert.deepEqual(
    project.acceptance.map((item) => [item.id, item.text]),
    [
      ['AC-2', '界面好看'],
      ['AC-1', '测试全绿'],
    ],
  )
  assert.equal(project.acceptanceProblem, '')
  assert.equal(state.nextPart().ok, true)
})

test('删掉的编号不复用：重新出现的同号标准被拒绝，要用更大的号', () => {
  const store = memoryStore()
  const state = machine(store)
  start(state, [COMMAND, JUDGED])

  // 用户删掉 AC-2，重新读入。
  store.write('demo', {
    acceptance:
      '# 验收标准\n\n## [AC-1] 测试全绿\n\n- 检查：命令 node --test\n- 期望退出码：0\n- 允许空输出：是\n- 证明了什么：命令 node --test 退出码 0\n- 没证明什么：没有覆盖测试之外的运行行为\n',
  })
  assert.equal(state.reopenCriteria({ by: 'user' }).ok, true)

  // 再把 AC-2 加回来 —— 那是个已经退役的编号。
  store.write('demo', {
    acceptance: [
      '# 验收标准',
      '',
      '## [AC-1] 测试全绿',
      '',
      '- 检查：命令 node --test',
      '- 期望退出码：0',
      '- 允许空输出：是',
      '- 证明了什么：命令 node --test 退出码 0',
      '- 没证明什么：没有覆盖测试之外的运行行为',
      '',
      '## [AC-2] 另一条完全不同的标准',
      '',
      '- 检查：判断型',
      '- 请你看什么：用户亲眼确认另一条标准',
      '',
    ].join('\n'),
  })

  const reopened = state.reopenCriteria({ by: 'user' })
  assert.equal(reopened.ok, false)
  assert.match(reopened.problem, /AC-2/)
  assert.match(reopened.problem, /不复用|退役/)
})

test('用更大的新编号加标准是被允许的', () => {
  const store = memoryStore()
  const state = machine(store)
  start(state, [COMMAND, JUDGED])

  store.write('demo', {
    acceptance: [
      '# 验收标准',
      '',
      '## [AC-1] 测试全绿',
      '',
      '- 检查：命令 node --test',
      '- 期望退出码：0',
      '- 允许空输出：是',
      '- 证明了什么：命令 node --test 退出码 0',
      '- 没证明什么：没有覆盖测试之外的运行行为',
      '',
      '## [AC-4] 新加的一条',
      '',
      '- 检查：判断型',
      '- 请你看什么：用户亲眼确认新加的一条',
      '',
    ].join('\n'),
  })

  const reopened = state.reopenCriteria({ by: 'user' })
  assert.equal(reopened.ok, true)
  assert.equal(reopened.count, 2)
})

test('期望退出码写错时被拒，而不是被悄悄当成 0', () => {
  const state = machine()

  const result = start(state, [
    { text: '测试全绿', check: { kind: 'command', command: 'node --test', expectExit: '1' } },
  ])

  assert.equal(result.ok, false)
  assert.match(result.problem, /退出码/)
})

test('批准路径同样会给删掉的编号登记退役，之后不能拿它复用', () => {
  const store = memoryStore()
  const state = machine(store)
  start(state, [COMMAND, JUDGED])

  const submitted = state.submitPlan({
    parts: [
      { title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] },
    ],
  })
  assert.equal(submitted.ok, true)
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)

  // 批准之后用户删掉 AC-2，改完计划再重新批准 —— 这条路径也要登记退役。
  store.write('demo', {
    acceptance:
      '# 验收标准\n\n## [AC-1] 测试全绿\n\n- 检查：命令 node --test\n- 期望退出码：0\n- 允许空输出：是\n- 证明了什么：命令 node --test 退出码 0\n- 没证明什么：没有覆盖测试之外的运行行为\n',
  })
  state.submitPlan({ parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }] })
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)

  // 现在把一条全新标准塞进 AC-2：它已经退役，必须被拒。
  store.write('demo', {
    acceptance: [
      '# 验收标准',
      '',
      '## [AC-1] 测试全绿',
      '',
      '- 检查：命令 node --test',
      '- 期望退出码：0',
      '- 允许空输出：是',
      '- 证明了什么：命令 node --test 退出码 0',
      '- 没证明什么：没有覆盖测试之外的运行行为',
      '',
      '## [AC-2] 全新的标准',
      '',
      '- 检查：判断型',
      '- 请你看什么：用户亲眼确认全新的标准',
      '',
    ].join('\n'),
  })

  const reopened = state.reopenCriteria({ by: 'user' })
  assert.equal(reopened.ok, false)
  assert.match(reopened.problem, /AC-2/)
})

// ── 检查声明：立项、批准与状态 ───────────────────────────────

test('新项目：命令 / 产物 / 判断型缺声明、半套、类型不符、换行、超长都被拒绝并点名', () => {
  const state = machine()
  const cases = [
    [
      { text: '测试全绿', check: { kind: 'command', command: 'node --test', expectExit: 0, allowEmptyOutput: true } },
      [/测试全绿/, /证明了什么/, /没证明什么/],
    ],
    [{ text: '测试全绿', check: { ...COMMAND.check, notProves: undefined } }, [/测试全绿/, /没证明什么/]],
    [{ text: '测试全绿', check: { ...COMMAND.check, proves: 123 } }, [/测试全绿/, /证明了什么/, /文字/]],
    [{ text: '测试全绿', check: { ...COMMAND.check, proves: '   ' } }, [/测试全绿/, /证明了什么/, /空/]],
    [
      { text: '测试全绿', check: { ...COMMAND.check, proves: '第一行\n第二行' } },
      [/测试全绿/, /证明了什么/, /换行/],
    ],
    [
      { text: '测试全绿', check: { ...COMMAND.check, notProves: '字'.repeat(301) } },
      [/测试全绿/, /没证明什么/, /300/],
    ],
    [{ text: '产物在', check: { kind: 'artifact', path: 'dist/app.js' } }, [/产物在/, /证明了什么/, /没证明什么/]],
    [{ text: '界面好看', check: { kind: 'judgement' } }, [/界面好看/, /请你看什么/]],
    [
      { text: '界面好看', check: { kind: 'judgement', lookFor: '看', proves: '多写' } },
      [/界面好看/, /证明了什么/],
    ],
    [{ text: '测试全绿', check: { ...COMMAND.check, lookFor: '多写' } }, [/测试全绿/, /请你看什么/]],
  ]

  for (const [item, patterns] of cases) {
    const result = start(state, [item])
    assert.equal(result.ok, false, JSON.stringify(item))
    for (const pattern of patterns) assert.match(result.problem, pattern)
  }
  assert.equal(state.status('demo').ok, false, '被拒时没有落盘')
})

test('声明原样写进验收标准文档并读得回来：命令 / 产物两项，判断型只有请你看什么', () => {
  const store = memoryStore()
  const state = machine(store)
  assert.equal(start(state, [COMMAND, ARTIFACT, JUDGED]).ok, true)

  const { project } = state.status('demo')
  assert.equal(project.acceptance[0].check.proves, COMMAND.check.proves)
  assert.equal(project.acceptance[0].check.notProves, COMMAND.check.notProves)
  assert.equal(project.acceptance[1].check.proves, ARTIFACT.check.proves)
  assert.equal(project.acceptance[2].check.lookFor, JUDGED.check.lookFor)
  assert.equal(project.acceptance[2].check.proves, undefined)

  const written = store.read('demo').acceptance
  assert.match(written, /- 证明了什么：命令 node --test 跑完且退出码为 0/)
  assert.match(written, /- 没证明什么：没有证明测试没覆盖到的行为/)
  assert.match(written, /- 请你看什么：打开界面亲眼看布局与文案是否顺眼/)
})

test('改声明与改命令同效：该条待批准并挡住派分与验收，其余检查的批准不变', async () => {
  const { store, state } = approved({
    acceptance: [COMMAND, JUDGED],
    parts: [{ title: '做全套', files: ['a.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] }],
  })
  const before = state.status('demo').project
  const otherBefore = before.checkApprovals.find((entry) => entry.id === 'AC-2')

  // 只改 AC-1 的「证明了什么」：标准正文、命令、退出码都没动。
  store.write('demo', {
    acceptance: store.read('demo').acceptance.replace(
      '- 证明了什么：命令 node --test 跑完且退出码为 0',
      '- 证明了什么：命令 node --test 跑完，退出码 0，且输出里有通过字样',
    ),
  })

  const changed = state.status('demo').project
  assert.deepEqual(changed.pendingCriteria, ['AC-1'])
  assert.deepEqual(changed.checkApprovals.find((entry) => entry.id === 'AC-2'), otherBefore)

  // 派分被挡：覆盖 AC-1 的部分不能开工。
  const blocked = await state.dispatchAll()
  assert.equal(blocked.ok, false)
  const next = state.nextPart()
  assert.equal(next.ok, false)
  assert.match(next.problem, /还没批准/)
  assert.match(next.problem, /AC-1/)

  // 单独批准要能带回新声明，批准后其余检查的批准时间与指纹保持不动。
  const approvedAgain = state.approveCriteria({ by: 'user', ids: ['AC-1'] })
  assert.equal(approvedAgain.ok, true)
  assert.deepEqual(approvedAgain.ids, ['AC-1'])
  assert.equal(
    approvedAgain.approved[0].check.proves,
    '命令 node --test 跑完，退出码 0，且输出里有通过字样',
  )
  const after = state.status('demo').project
  assert.deepEqual(after.pendingCriteria, [])
  assert.notEqual(
    after.checkApprovals.find((entry) => entry.id === 'AC-1').hash,
    before.checkApprovals.find((entry) => entry.id === 'AC-1').hash,
    '重新批准后钉下的是含新声明的检查指纹',
  )
  assert.deepEqual(after.checkApprovals.find((entry) => entry.id === 'AC-2'), otherBefore)

  // 验收同样受影响：派分回来后改声明，验收被挡。
  assert.equal((await state.dispatchAll()).ok, true)
  store.write('demo', {
    acceptance: store.read('demo').acceptance.replace(
      '- 没证明什么：没有证明测试没覆盖到的行为',
      '- 没证明什么：没有证明测试没覆盖到的行为，也没验证浏览器',
    ),
  })
  const verifyBlocked = state.verifyPart({ part: 'P1' })
  assert.equal(verifyBlocked.ok, false)
  assert.match(verifyBlocked.problem, /还没批准/)
})

test('计划批准要求每条检查都有声明：缺声明的旧检查被点名拒绝，不写批准', () => {
  const store = memoryStore()
  const state = machine(store)
  assert.equal(start(state, [COMMAND, JUDGED]).ok, true)
  state.submitPlan({
    parts: [{ title: '做全套', files: ['a.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] }],
  })
  // 用户手改成没有声明的旧检查，并用 criteria 重读（此时内容指纹对得上、计划待批准）。
  store.write('demo', {
    acceptance:
      '# 验收标准\n\n## [AC-1] 测试全绿\n\n- 检查：命令 node --test\n- 期望退出码：0\n- 允许空输出：是\n\n## [AC-2] 界面好看\n\n- 检查：判断型\n',
  })
  assert.equal(state.reopenCriteria({ by: 'user' }).ok, true)

  const result = state.approvePlan({ by: 'user' })
  assert.equal(result.ok, false)
  assert.match(result.problem, /AC-1/)
  assert.match(result.problem, /证明了什么/)
  assert.match(result.problem, /没证明什么/)
  assert.match(result.problem, /AC-2/)
  assert.match(result.problem, /请你看什么/)

  const { project } = state.status('demo')
  assert.equal(project.phase, 'awaiting-approval')
  assert.equal(project.approvals.filter((record) => record.kind === 'approved').length, 0)
  assert.deepEqual(project.missingClaims, ['AC-1', 'AC-2'])
})

test('单独批准拒绝为缺声明的检查写入批准，且拒绝不改变状态', () => {
  const store = memoryStore()
  const state = machine(store)
  assert.equal(start(state, [JUDGED]).ok, true)
  state.submitPlan({ parts: [{ title: '做', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)

  store.write('demo', {
    acceptance: '# 验收标准\n\n## [AC-1] 界面好看\n\n- 检查：判断型\n',
  })
  assert.equal(state.reopenCriteria({ by: 'user' }).ok, true)
  const before = store.read('demo').project

  const refused = state.approveCriteria({ by: 'user' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /AC-1/)
  assert.match(refused.problem, /请你看什么/)
  assert.equal(store.read('demo').project, before, '拒绝时一字不写')
  assert.deepEqual(state.status('demo').project.pendingCriteria, ['AC-1'])
})

test('状态显示每条检查与声明原文；旧检查显式标成未声明，不冒充已有声明', () => {
  const store = memoryStore()
  const state = machine(store)
  assert.equal(start(state, [COMMAND, JUDGED]).ok, true)
  state.submitPlan({
    parts: [{ title: '做全套', files: ['a.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] }],
  })

  const text = formatStatus(state.status('demo').project)
  assert.match(text, /检查：命令 node --test/)
  assert.match(text, /证明了什么：命令 node --test 跑完且退出码为 0/)
  assert.match(text, /没证明什么：没有证明测试没覆盖到的行为/)
  assert.match(text, /请你看什么：打开界面亲眼看布局与文案是否顺眼/)
  assert.match(text, /同意计划 = 同意每条检查及其声明/)

  // 旧格式 2 文件：一条声明都没写，仍然读得出来，但要标「旧检查」。
  const oldStore = memoryStore()
  oldStore.write('demo', {
    project:
      '# demo\n\n阶段：executing\n\n格式：2\n\n## 目标\n\n做点事\n\n## 审批\n\n- 2026-11-23T05:00:00.000Z 批准\n',
    acceptance:
      '# 验收标准\n\n## [AC-1] 能看见\n\n- 检查：命令 check\n- 期望退出码：0\n- 允许空输出：是\n\n## [AC-2] 界面好看\n\n- 检查：判断型\n',
    plan: '# 计划\n\n## [P1] 甲\n\n- 依赖：无\n- 证据：test\n- 覆盖：AC-1\n- 文件：a.js\n\n## [P2] 乙\n\n- 依赖：无\n- 证据：test\n- 覆盖：AC-2\n- 文件：b.js\n',
    parts: '# 部分记录\n',
  })
  const loaded = machine(oldStore).status('demo')
  assert.equal(loaded.ok, true)
  assert.deepEqual(loaded.project.missingClaims, ['AC-1', 'AC-2'])
  const oldText = formatStatus(loaded.project)
  assert.match(oldText, /证明了什么：未声明证明范围（旧检查）/)
  assert.match(oldText, /没证明什么：未声明证明范围（旧检查）/)
  assert.match(oldText, /请你看什么：未写明请你看什么（旧检查）/)
  assert.match(oldText, /缺检查声明：AC-1、AC-2/)
})

test('证据快照从验收到收尾：通过、待确认与整体核对都按当时声明展示', async () => {
  const store = memoryStore()
  const state = world({
    store,
    runChild: async () => REPORT,
    runVerify: () => ({ ok: true, code: 0, output: 'all ok' }),
  }).state
  const OVERALL = {
    kind: 'command',
    command: 'node --test',
    proves: '整体核对：node --test 退出码 0 且输出 all ok',
    notProves: '整体核对：没验证浏览器界面',
  }
  assert.equal(
    state.startProject({
      name: 'demo',
      goal: '把登录做出来',
      acceptance: [COMMAND, JUDGED],
      verify: OVERALL,
    }).ok,
    true,
  )
  state.submitPlan({
    parts: [{ title: '做全套', files: ['a.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] }],
  })
  state.approvePlan({ by: 'user' })
  await state.dispatchNext()

  // 机械检查通过 + 判断型待确认：两种结果各自带着当时的声明快照。
  const verified = state.verifyPart({ part: 'P1' })
  assert.equal(verified.verdict, 'needs-user-verification')
  assert.deepEqual(verified.checks[0].snapshot, {
    kind: 'machine',
    proves: COMMAND.check.proves,
    notProves: COMMAND.check.notProves,
  })
  assert.deepEqual(verified.checks[1].snapshot, {
    kind: 'judgement',
    lookFor: JUDGED.check.lookFor,
  })

  const pending = state.status('demo').project
  const pendingText = formatStatus(pending)
  assert.match(pendingText, /AC-1 通过/)
  assert.match(pendingText, /证明了什么：命令 node --test 跑完且退出码为 0/)
  assert.match(pendingText, /没证明什么：没有证明测试没覆盖到的行为/)
  assert.match(pendingText, /AC-2 待你确认/)
  assert.match(pendingText, /请你看什么：打开界面亲眼看布局与文案是否顺眼/)
  assert.match(pendingText, /当时检查的结果与声明/)

  // 面板详情的最近检查与待确认候选是同一份材料。
  const pendingDetail = projectDetail(pending)
  assert.deepEqual(pendingDetail.parts[0].latestCheck.checks, pending.decision.checks)
  assert.equal(pendingDetail.parts[0].latestCheck.checks[1].stateLabel, '待你确认')

  assert.equal(state.confirmPart({ by: 'user' }).ok, true)
  const run = state.acceptRun({ summary: '逐条跑过', evidence: ['test：node --test 全绿'] })
  assert.equal(run.ok, true, run.problem)

  // 收尾记录固定重跑 AC 检查的快照，并单独留一条整体核对的结果与声明。
  const done = state.status('demo').project
  const record = done.acceptanceRun.at(-1)
  assert.deepEqual(record.checks.map((item) => item.id), ['AC-1'])
  assert.deepEqual(record.checks[0].snapshot, {
    kind: 'machine',
    proves: COMMAND.check.proves,
    notProves: COMMAND.check.notProves,
  })
  assert.deepEqual(record.overall, {
    command: 'node --test',
    ok: true,
    code: 0,
    snapshot: { kind: 'machine', proves: OVERALL.proves, notProves: OVERALL.notProves },
  })

  const acceptanceText = formatStatus(done)
  const section = acceptanceText.slice(acceptanceText.indexOf('收尾验收：'))
  assert.match(section, /最近一次收尾验收重跑的检查与当时声明/)
  assert.match(section, /证明了什么：命令 node --test 跑完且退出码为 0/)
  assert.match(section, /整体核对（项目级命令检查，不占 AC 编号）/)
  assert.match(section, /证明了什么：整体核对：node --test 退出码 0 且输出 all ok/)
  assert.match(section, /没证明什么：整体核对：没验证浏览器界面/)

  const acceptanceDetail = projectDetail(done)
  assert.equal(acceptanceDetail.decision.kind, 'confirm-acceptance')
  assert.equal(acceptanceDetail.decision.overall.command, 'node --test')
  assert.equal(acceptanceDetail.decision.overall.claims[0].text, OVERALL.proves)
  assert.deepEqual(acceptanceDetail.acceptanceStage.checks, acceptanceDetail.decision.checks)
  assert.deepEqual(acceptanceDetail.acceptanceStage.overall, acceptanceDetail.decision.overall)
})

test('改声明并重批端到端：旧待确认部分与旧收尾作废，重验重跑后新快照生效', async () => {
  const clock = manualClock()
  const { store, state } = world({
    now: clock.now,
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => REPORT,
  })
  assert.equal(
    start(state, [COMMAND, JUDGED]).ok,
    true,
  )
  state.submitPlan({
    parts: [{ title: '做全套', files: ['a.js'], evidence: 'test', covers: ['AC-1', 'AC-2'] }],
  })
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  assert.equal(state.confirmPart({ by: 'user', part: 'P1' }).ok, true)
  assert.equal(state.acceptRun({ summary: '逐条跑过', evidence: ['test：全绿'] }).ok, true)

  clock.tick()
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '- 证明了什么：命令 node --test 跑完且退出码为 0',
        '- 证明了什么：命令 node --test 跑过，退出码为 0 且输出里有通过字样',
      ),
  })
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)
  let project = state.status('demo').project
  assert.equal(project.partStatus.P1, 'needs-reverify')
  assert.equal(project.acceptancePending, false)
  assert.equal(project.acceptanceStale, true)
  assert.equal(project.decision.kind, null)
  const refused = state.acceptProject({ by: 'user' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /旧结果已作废/)

  clock.tick()
  assert.equal(state.nextPart().part.id, 'P1')
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  assert.equal(state.confirmPart({ by: 'user', part: 'P1' }).ok, true)
  project = state.status('demo').project
  assert.equal(project.allPartsVerified, true)
  assert.equal(project.acceptanceStage.state, 'needs-run')
  assert.equal(project.acceptanceStage.stale, true)
  assert.equal(project.decision.kind, null)

  clock.tick()
  assert.equal(state.acceptRun({ summary: '重新跑过', evidence: ['test：全绿'] }).ok, true)
  project = state.status('demo').project
  assert.equal(project.decision.kind, 'confirm-acceptance')
  assert.equal(project.acceptanceStale, false)
  const runs = project.acceptanceRun.filter(
    (record) => record.status === 'needs-user-verification' && record.checks?.length > 0,
  )
  assert.equal(runs.length, 2)
  assert.equal(runs[0].checks[0].snapshot.proves, '命令 node --test 跑完且退出码为 0')
  assert.equal(
    runs[1].checks[0].snapshot.proves,
    '命令 node --test 跑过，退出码为 0 且输出里有通过字样',
  )
  const pendingPart = project.records.filter(
    (record) => record.partId === 'P1' && record.status === 'needs-user-verification',
  )
  assert.equal(pendingPart.length, 2)
  assert.equal(pendingPart[0].checks[1].snapshot.lookFor, '打开界面亲眼看布局与文案是否顺眼')
  assert.equal(pendingPart[1].checks[1].snapshot.lookFor, '打开界面亲眼看布局与文案是否顺眼')
  assert.equal(state.acceptProject({ by: 'user' }).ok, true)
  assert.equal(state.status('demo').project.allDone, true)
})

test('旧项目完整补齐路径（含整体核对与旧证据）：补写 → 重批计划 → 单条批准 → 需重验 → 重验与收尾带新快照', async () => {
  const clock = manualClock()
  const store = memoryStore()
  const OVERALL_OLD = {
    kind: 'command',
    command: 'node --test',
    proves: '整体核对：node --test 退出码 0，说明全部用例都跑过',
    notProves: '整体核对没有覆盖真实界面里的点击与文案',
  }
  const state = world({
    store,
    now: clock.now,
    runChild: async () => REPORT,
    runCommand: () => ({ code: 0, output: 'ok' }),
    runVerify: () => ({ ok: true, code: 0, output: 'ok' }),
    preRun: false,
  }).state
  assert.equal(
    state.startProject({
      name: 'demo',
      goal: '把登录做出来',
      acceptance: [COMMAND],
      verify: OVERALL_OLD,
    }).ok,
    true,
  )
  state.submitPlan({
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  assert.equal(state.approvePlan({ by: 'user' }).ok, true)
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')

  // 把盘上文件改回 0.8.1 的旧项目：检查与整体核对都没写声明，旧记录也没有声明快照。
  asLegacyProject(store, 'demo', { standard: true, overall: true })
  store.write('demo', { parts: stripSnapshotLines(store.read('demo').parts) })
  assert.doesNotMatch(store.read('demo').parts, /\[声明\]/)

  let project = state.status('demo').project
  assert.equal(project.legacy, false, '格式 2 不迁移也照读')
  assert.equal(project.formatVersion, 2)
  assert.deepEqual(project.missingClaims, ['AC-1'])
  assert.equal(project.verifyMissingClaims, true)
  assert.equal(project.verifyPending, false, '旧整体核对缺声明不撤销已批准计划')
  assert.equal(project.partStatus.P1, 'accepted')
  assert.equal(project.records.find((record) => record.status === 'accepted').checks[0].snapshot, null)
  const oldText = formatStatus(project)
  assert.match(oldText, /证明了什么：未声明证明范围（旧检查）/)
  assert.match(oldText, /缺检查声明：AC-1/)
  assert.match(oldText, /整体核对还缺声明/)
  assert.match(oldText, /旧记录未保存检查声明/)
  const detail = projectDetail(project)
  assert.equal(detail.project.verifyMissingClaims, true)
  assert.equal(detail.overallCheck.missing, true)
  assert.equal(detail.criteria[0].claims[1].missing, true)

  // 补齐前：验收 / 收尾 / 单条批准 / 重批计划都点名挡住，状态一字不改。
  const before = JSON.stringify(store.read('demo'))
  for (const [what, result] of [
    ['verifyPart', state.verifyPart({ part: 'P1' })],
    ['acceptRun', state.acceptRun({ summary: '逐条跑过', evidence: ['test：全绿'] })],
    ['approveCriteria', state.approveCriteria({ by: 'user' })],
    ['approvePlan', state.approvePlan({ by: 'user' })],
    ['acceptProject', state.acceptProject({ by: 'user' })],
  ]) {
    assert.equal(result.ok, false, what)
    assert.match(result.problem, /整体核对|缺声明/, what)
  }
  assert.equal(JSON.stringify(store.read('demo')), before, '被拒时一字不写')

  // 主对话补写声明（不改验收标准正文，也不改格式版本）。
  clock.tick()
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '- 允许空输出：是\n',
        '- 允许空输出：是\n- 证明了什么：命令 node --test 退出码为 0\n- 没证明什么：没有覆盖命令 node --test 之外的其它行为\n',
      ),
    project: store
      .read('demo')
      .project.replace(
        '命令：node --test\n',
        `命令：node --test\n证明了什么：${OVERALL_OLD.proves}\n没证明什么：${OVERALL_OLD.notProves}\n`,
      ),
  })
  project = state.status('demo').project
  assert.deepEqual(project.missingClaims, [])
  assert.equal(project.verifyMissingClaims, false)
  assert.deepEqual(project.pendingCriteria, ['AC-1'])
  assert.equal(project.verifyPending, true, '整体核对声明改过，要重新批准计划')
  assert.equal(project.phase, 'awaiting-approval')
  assert.equal(project.partStatus.P1, 'accepted', '重批前旧通过还没被作废')

  // 整体核对待重批期间：派分 / 验收 / 收尾 / 单条批准都被挡住。
  for (const result of [
    state.nextPart(),
    state.verifyPart({ part: 'P1' }),
    state.acceptRun({ summary: '逐条跑过', evidence: ['test：全绿'] }),
    state.approveCriteria({ by: 'user' }),
  ]) {
    assert.equal(result.ok, false)
    assert.match(result.problem, /整体核对/)
    assert.match(result.problem, /重新批准计划/)
  }

  // 重新批准计划只重钉整体核对；AC 检查仍待逐条批准，已有批准与旧结果不被重置。
  clock.tick()
  const reapproved = state.approvePlan({ by: 'user' })
  assert.equal(reapproved.ok, true, reapproved.problem)
  assert.equal(reapproved.verifyReapproved, true)
  project = state.status('demo').project
  assert.equal(project.verifyPending, false)
  assert.deepEqual(project.pendingCriteria, ['AC-1'])
  assert.equal(project.partStatus.P1, 'accepted')

  // 用户逐条批准 AC 检查：覆盖它的旧通过部分变成「需重验」。
  clock.tick()
  const approvedChecks = state.approveCriteria({ by: 'user' })
  assert.equal(approvedChecks.ok, true, approvedChecks.problem)
  assert.deepEqual(approvedChecks.ids, ['AC-1'])
  assert.equal(approvedChecks.approved[0].check.proves, '命令 node --test 退出码为 0')
  project = state.status('demo').project
  assert.deepEqual(project.pendingCriteria, [])
  assert.equal(project.partStatus.P1, 'needs-reverify')
  assert.equal(project.verified.has('P1'), false)
  assert.equal(project.phase, 'executing')
  assert.match(formatStatus(project), /按旧检查验过，需重验/)
  assert.equal(projectDetail(project).parts[0].statusLabel, '按旧检查验过，需重验')

  // 重新派分、重新验收：新结果带新声明快照，旧记录仍是旧的「无快照」。
  clock.tick()
  assert.equal(state.nextPart().part.id, 'P1')
  assert.equal((await state.dispatchNext()).ok, true)
  clock.tick()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  project = state.status('demo').project
  const accepted = project.records.filter((record) => record.status === 'accepted')
  assert.equal(accepted.length, 2)
  assert.equal(accepted[0].checks[0].snapshot, null, '旧记录没有快照，不回填')
  assert.deepEqual(accepted[1].checks[0].snapshot, {
    kind: 'machine',
    proves: '命令 node --test 退出码为 0',
    notProves: '没有覆盖命令 node --test 之外的其它行为',
  })
  assert.equal(project.verified.has('P1'), true)

  // 收尾验收重跑 AC 检查与整体核对：快照都换成新声明，整体核对仍单独一条。
  clock.tick()
  const run = state.acceptRun({ summary: '逐条跑过', evidence: ['test：node --test 全绿'] })
  assert.equal(run.ok, true, run.problem)
  project = state.status('demo').project
  const record = project.acceptanceRun.at(-1)
  assert.deepEqual(record.checks[0].snapshot, {
    kind: 'machine',
    proves: '命令 node --test 退出码为 0',
    notProves: '没有覆盖命令 node --test 之外的其它行为',
  })
  assert.deepEqual(record.overall, {
    command: 'node --test',
    ok: true,
    code: 0,
    snapshot: { kind: 'machine', proves: OVERALL_OLD.proves, notProves: OVERALL_OLD.notProves },
  })
  assert.equal(project.decision.kind, 'confirm-acceptance')
  assert.equal(project.decision.overall.claims[0].text, OVERALL_OLD.proves)
  assert.equal(project.decision.missingClaims.length, 0)
  assert.match(formatStatus(project), /整体核对（项目级命令检查，不占 AC 编号）/)

  // 用户点头：项目完成；旧的 accepted 记录仍只有旧的无快照，没有被新声明回填。
  assert.equal(state.acceptProject({ by: 'user' }).ok, true)
  project = state.status('demo').project
  assert.equal(project.allDone, true)
  assert.equal(project.records.find((entry) => entry.status === 'accepted').checks[0].snapshot, null)
})
