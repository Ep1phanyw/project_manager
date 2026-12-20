import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createProjectState } from '../lib/project-state.js'
import { checkReport } from '../lib/report-rules.js'
import { checkResultView } from '../lib/checks.js'
import { formatStatus } from '../lib/format.js'
import { memoryStore } from './memory-store.js'
import { checked, judged } from './fixtures.js'
import { REVIEW, approved, manualClock } from './world.js'

const AT = '2026-11-23T06:00:00.000Z'

const DONE_REPORT = {
  ok: true,
  report: {
    status: 'done',
    summary: '登录页做完了',
    evidence: ['test：node --test 全绿（12 条）'],
    review: REVIEW,
  },
}

function scenario(responses = [DONE_REPORT], { failing = false } = {}) {
  // 世界由 test/world.js 搭；命令输出文案要与用例里的断言一致，所以显式注入。
  return approved({
    goal: '把登录流程做出来',
    acceptance: checked(['能登录']),
    parts: [
      { title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '接后端', dependsOn: ['P1'], files: ['src/api.js'], evidence: 'test', covers: ['AC-1'] },
    ],
    runCommand: () => ({
      code: failing ? 1 : 0,
      output: failing ? '断言失败：期望 2 得到 1' : 'ok',
    }),
    runChild: async () => responses.shift() ?? DONE_REPORT,
  })
}

test('子对话报完成后不会自动算完成，依赖它的部分仍然派不出去', async () => {
  const { state } = scenario()

  await state.dispatchNext()

  const { project } = state.status()
  assert.equal(project.partStatus.P1, 'done')

  const next = state.nextPart()
  assert.equal(next.ok, false)
  assert.match(next.problem, /验收/)
})

test('验收通过后这一部分才算完成，依赖放行', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  const verified = state.verifyPart({ part: 'P1', reason: 'AC-1 由测试覆盖' })
  assert.equal(verified.ok, true)

  const { project } = state.status()
  assert.equal(project.partStatus.P1, 'accepted')

  const next = state.nextPart()
  assert.equal(next.ok, true)
  assert.equal(next.part.id, 'P2')
})

test('验收结论由插件算出，理由只是备注', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  const result = state.verifyPart({ part: 'P1' })

  assert.equal(result.ok, true)
  assert.equal(result.verdict, 'accepted')
  assert.equal(state.status().project.partStatus.P1, 'accepted')
})

test('还没有候选回报时不能验收', () => {
  const { state } = scenario()

  const result = state.verifyPart({ part: 'P1' })

  assert.equal(result.ok, false)
  assert.match(result.problem, /回报/)
})

test('检查没过就自动打回，记录里写明哪条标准没过', async () => {
  const { state } = scenario([DONE_REPORT], { failing: true })
  await state.dispatchNext()

  const result = state.verifyPart({ part: 'P1' })

  assert.equal(result.ok, true)
  assert.equal(result.verdict, 'returned')
  assert.deepEqual(result.failures, ['AC-1'])
  assert.equal(state.status().project.partStatus.P1, 'returned')

  const next = state.nextPart()
  assert.equal(next.ok, true)
  assert.equal(next.part.id, 'P1')
})

test('模型传 verdict 不起作用：结论只看检查结果', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  const result = state.verifyPart({ part: 'P1', reason: '我觉得不行' })

  assert.equal(result.ok, true)
  assert.equal(result.verdict, 'accepted', '检查全过就是过，模型说什么不算')
})

test('打回后重派，轮次递增，失败明细留在历史里', async () => {
  const { state } = scenario([DONE_REPORT, DONE_REPORT], { failing: true })
  await state.dispatchNext()
  state.verifyPart({ part: 'P1' })

  const second = await state.dispatchNext()

  assert.equal(second.part.id, 'P1')
  assert.equal(second.attempt, 2)

  const { project } = state.status()
  const returned = project.records.find((record) => record.status === 'returned')
  assert.match(returned.summary, /AC-1/)
  assert.equal(returned.checks[0].ok, false)
})

test('失败记录带着检查的原始输出，事后能逐条复核', async () => {
  const { store, state } = scenario([DONE_REPORT], { failing: true })
  await state.dispatchNext()
  state.verifyPart({ part: 'P1' })

  const { project } = state.status()
  const returned = project.records.find((record) => record.status === 'returned')

  assert.equal(returned.checks.length, 1)
  assert.equal(returned.checks[0].id, 'AC-1')
  assert.match(returned.checks[0].detail, /退出码 1/)
  assert.match(returned.checks[0].detail, /断言失败/)
  assert.match(store.read('demo').parts, /### 检查/)
})

test('覆盖判断型标准的部分：检查全过后进待确认，不是直接算通过', async () => {
  const store = memoryStore()
  const state = createProjectState({
    runCommand: () => ({ code: 0, output: 'ok' }),
    store,
    now: () => Date.parse(AT),
    runChild: async () => DONE_REPORT,
  })
  state.startProject({ name: 'demo', goal: '做点事', acceptance: judged(['界面好看']) })
  state.submitPlan({
    parts: [{ title: '做界面', files: ['src/ui.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  state.approvePlan({ by: 'user' })
  await state.dispatchNext()

  const result = state.verifyPart({ part: 'P1' })

  assert.equal(result.ok, true)
  assert.equal(result.verdict, 'needs-user-verification')
  assert.deepEqual(result.judgements, ['AC-1'])
  assert.equal(state.status().project.partStatus.P1, 'needs-user-verification')

  // 用户点头之后才算完成 —— 判断型标准只归用户。
  assert.equal(state.confirmPart({ by: 'user', note: '看过了' }).ok, true)
  assert.equal(state.status().project.partStatus.P1, 'confirmed')
})

test('手写一条「验收通过」绕不过验收', () => {
  const { store, state } = scenario()
  store.write('demo', {
    parts:
      '# 部分记录\n\n## [P1] 第 1 次 · 2026-11-23T06:00:00.000Z\n\n- 状态：accepted\n\n### 理由\n\n  OK\n',
  })

  const { project } = state.status()
  assert.equal(project.partStatus.P1, 'unverified-acceptance')

  const next = state.nextPart()
  assert.equal(next.ok, true)
  assert.equal(next.part.id, 'P1')
})

test('验收通过的记录保留它所验收的证据，事后能复核', async () => {
  const { state } = scenario()
  await state.dispatchNext()

  state.verifyPart({ part: 'P1', reason: 'AC-1 对上' })

  const accepted = state.status().project.records.find((record) => record.status === 'accepted')
  assert.deepEqual(accepted.evidence, ['test：node --test 全绿（12 条）'])
})

test('未批准时不能验收', async () => {
  const { state } = scenario()
  await state.dispatchNext()
  state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })

  const result = state.verifyPart({ part: 'P1', reason: '看过了' })

  assert.equal(result.ok, false)
  assert.match(result.problem, /批准/)
})

test('改了计划之后旧的验收不再作数', async () => {
  const { state } = scenario()
  await state.dispatchNext()
  state.verifyPart({ part: 'P1', reason: 'AC-1 对上' })
  assert.equal(state.nextPart().part.id, 'P2')

  const revised = state.submitPlan({
    parts: [
      { title: '重做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '接后端', dependsOn: ['P1'], files: ['src/api.js'], evidence: 'test', covers: ['AC-1'] },
    ],
  })

  assert.equal(revised.ok, true)
  assert.equal(state.status().project.records.length, 0)
  assert.match(state.nextPart().problem, /批准/)
})

test('计划里没有这个部分时验收被拒', async () => {
  const { state } = scenario()

  const result = state.verifyPart({ part: 'P9', reason: '随便' })

  assert.equal(result.ok, false)
  assert.match(result.problem, /P9/)
})

// ── 审查不是证据：不参与验收判定 ────────────────────────────

test('审查里写了问题，检查全过照样验收通过 —— 审查只记录、不当闸门', async () => {
  const critical = {
    ok: true,
    report: {
      status: 'done',
      summary: '做完了',
      evidence: ['test：node --test 全绿（12 条）'],
      review: {
        architecture: [
          '接口：verifyPart(part) 由主对话经工具调用；入参 part，返回 { ok, verdict }；错误走 problem（lib/project-state.js:738）',
          '接口变化：变深 —— 验收结论仍只在 verifyPart 一处算（lib/project-state.js:738）',
          'src/login.js 与 src/session.js 可以合成一个深模块（src/login.js）',
        ],
        standards: ['src/login.js:12 命中了「重复的 switch/if 级联」（src/login.js）'],
        spec: ['AC-1 对应的行为补上了（src/login.js）'],
      },
    },
  }
  const { state } = scenario([critical])
  await state.dispatchNext()

  const result = state.verifyPart({ part: 'P1' })

  assert.equal(result.ok, true)
  assert.equal(result.verdict, 'accepted')
})

test('老记录没有审查小节也能验收：它只是可选小节', () => {
  const { store, state } = scenario()

  store.write('demo', {
    parts: [
      '# 部分记录',
      '',
      `## [P1] 第 1 次 · ${AT}`,
      '',
      '- 状态：done',
      '',
      '### 摘要',
      '',
      '  做完了',
      '',
      '### 证据',
      '',
      '  - test：node --test 全绿（12 条）',
      '',
    ].join('\n'),
  })

  const result = state.verifyPart({ part: 'P1' })

  assert.equal(result.ok, true, result.problem)
  assert.equal(result.verdict, 'accepted')
})

// ── 接口先讲清：完成回报的架构轴 ────────────────────────────

const REPORT_PART = { id: 'P1', evidence: 'test' }
const REPORT_PROJECT = { records: [] }
const DONE_BASE = { status: 'done', summary: '做完了', evidence: ['test：全绿'] }
const DRAFT = '接口：verifyPart(part) 由主对话调用，入参 part，返回 { ok, verdict }，错误走 problem（lib/project-state.js:738）'
const CHANGE = '接口变化：没变 —— 没有动模块边界（lib/project-state.js:738）'
const FULL_REVIEW = {
  architecture: [DRAFT, CHANGE],
  standards: ['照仓库既有约定写（CONTRIBUTING.md）'],
  spec: ['AC-1 覆盖到了（test/verify.test.js）'],
}

test('接口先讲清：缺「接口：」草案的完成回报被判不合规', () => {
  const problem = checkReport(
    { ...DONE_BASE, review: { ...FULL_REVIEW, architecture: [CHANGE] } },
    REPORT_PART,
    REPORT_PROJECT,
  )

  assert.match(problem, /接口先讲清/)
  assert.match(problem, /接口：/)
  assert.match(problem, /文件位置/)
})

test('接口先讲清：缺「接口变化：」回答的完成回报同样不合规', () => {
  const problem = checkReport(
    { ...DONE_BASE, review: { ...FULL_REVIEW, architecture: [DRAFT] } },
    REPORT_PART,
    REPORT_PROJECT,
  )

  assert.match(problem, /接口变化：/)
})

test('接口先讲清：两条都缺时一次说清，不留到下一轮', () => {
  const problem = checkReport(
    {
      ...DONE_BASE,
      review: { ...FULL_REVIEW, architecture: ['只是一条发现（lib/foo.js:1）'] },
    },
    REPORT_PART,
    REPORT_PROJECT,
  )

  assert.match(problem, /接口：/)
  assert.match(problem, /接口变化：/)
})

test('接口先讲清：两条齐全的完成回报收下', () => {
  assert.equal(checkReport({ ...DONE_BASE, review: FULL_REVIEW }, REPORT_PART, REPORT_PROJECT), '')
})

test('接口先讲清：接口条目没写文件位置时，仍先被「每条都要带位置」挡住', () => {
  const problem = checkReport(
    {
      ...DONE_BASE,
      review: { ...FULL_REVIEW, architecture: ['接口：没写位置的草案', CHANGE] },
    },
    REPORT_PART,
    REPORT_PROJECT,
  )

  assert.match(problem, /文件位置/)
})

// ── 证据快照：当时的检查声明固定写进记录 ──────────────────────

const APPROVED_CLAIMS = {
  proves: '命令 check 的退出码是 0（本次假执行器固定通过）',
  notProves: '没有覆盖命令 check 之外的其它行为',
}

test('通过时固定当时的声明快照：插件从已批准的定义抄，不取子对话回报', async () => {
  const forged = '子对话伪造的声明：一切都已经证明过了'
  const { state, store } = approved({
    goal: '把登录流程做出来',
    acceptance: checked(['能登录']),
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => ({
      ok: true,
      report: {
        status: 'done',
        summary: '做完了',
        evidence: [`test：全绿（${forged}）`, `[声明] 证明了什么：${forged}`],
        review: REVIEW,
      },
    }),
  })
  await state.dispatchNext()

  const result = state.verifyPart({ part: 'P1' })
  assert.equal(result.verdict, 'accepted')

  // 返回的每条结果都带着快照。
  assert.deepEqual(result.checks[0].snapshot, { kind: 'machine', ...APPROVED_CLAIMS })

  const { project } = state.status()
  const accepted = project.records.find((record) => record.status === 'accepted')
  assert.deepEqual(accepted.checks[0].snapshot, { kind: 'machine', ...APPROVED_CLAIMS })
  assert.notEqual(accepted.checks[0].snapshot.proves, forged)

  // 落盘的快照来自已批准定义；子对话那两行只是在证据自由文本里，没变成快照。
  const raw = store.read('demo').parts
  assert.match(raw, /\[声明\] 证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）/)
  assert.match(raw, /\[声明\] 没证明什么：没有覆盖命令 check 之外的其它行为/)
  const checksSection = raw.slice(raw.indexOf('### 检查'))
  assert.ok(!checksSection.includes(forged), '伪造的声明字段不能写进快照')
  // 伪造文本仍在证据自由文本里，照旧是证据，不是声明。
  assert.ok(accepted.evidence.join('\n').includes(forged))
})

test('不通过也固定当时的声明快照：状态里说本次未通过、没有证明它', async () => {
  const { state } = scenario([DONE_REPORT], { failing: true })
  await state.dispatchNext()

  const result = state.verifyPart({ part: 'P1' })
  assert.equal(result.verdict, 'returned')
  assert.deepEqual(result.checks[0].snapshot, { kind: 'machine', ...APPROVED_CLAIMS })

  const { project } = state.status()
  const returned = project.records.find((record) => record.status === 'returned')
  assert.deepEqual(returned.checks[0].snapshot, { kind: 'machine', ...APPROVED_CLAIMS })

  const view = checkResultView(returned.checks[0])
  assert.equal(view.stateLabel, '不通过')
  assert.match(view.note, /本次未通过，因此没有证明它/)
  assert.deepEqual(
    view.claims.map((claim) => claim.label),
    ['当时打算证明什么', '没证明什么'],
  )
  assert.equal(view.claims[0].text, APPROVED_CLAIMS.proves, '原文照登，只换说法')

  const text = formatStatus(project)
  const section = text.slice(text.indexOf('最近一次检查'))
  assert.match(section, /AC-1 不通过/)
  assert.match(section, /本次未通过，因此没有证明它/)
  assert.match(section, /当时打算证明什么：命令 check 的退出码是 0（本次假执行器固定通过）/)
  assert.doesNotMatch(section, /(?:^|\s)证明了什么：/, '失败结果不能把未证明的写成已证明')
})

test('判断型的结果只带「请你看什么」快照，记录写成待确认而不是通过', async () => {
  const { state, store } = approved({
    acceptance: judged(['界面好看']),
    parts: [{ title: '做界面', files: ['src/ui.js'], evidence: 'test', covers: ['AC-1'] }],
    runChild: async () => DONE_REPORT,
  })
  await state.dispatchNext()

  const result = state.verifyPart({ part: 'P1' })
  assert.equal(result.verdict, 'needs-user-verification')
  assert.equal(result.checks[0].judged, true)
  assert.deepEqual(result.checks[0].snapshot, {
    kind: 'judgement',
    lookFor: '请用户亲眼确认「界面好看」是否成立',
  })

  const raw = store.read('demo').parts
  assert.match(raw, /  - AC-1 待确认：判断型：留给你亲眼判断/)
  assert.match(raw, /\[声明\] 请你看什么：请用户亲眼确认「界面好看」是否成立/)
  assert.doesNotMatch(raw, /AC-1 通过/)
  assert.doesNotMatch(raw, /\[声明\] 证明了什么/)

  const { project } = state.status()
  const pending = project.records.find((record) => record.status === 'needs-user-verification')
  const view = checkResultView(pending.checks[0])
  assert.equal(view.stateLabel, '待你确认')
  assert.match(view.note, /不算机械通过/)

  // 待确认卡片（裁决与状态文本两条路）都带这份快照。
  assert.deepEqual(
    project.decision.checks[0].claims.map((claim) => [claim.label, claim.text]),
    [['请你看什么', '请用户亲眼确认「界面好看」是否成立']],
  )
  const text = formatStatus(project)
  assert.match(text, /当时检查的结果与声明/)
  assert.match(text, /AC-1 待你确认/)
  assert.match(text, /请你看什么：请用户亲眼确认「界面好看」是否成立/)
})

test('旧记录没有快照也能读：标「旧记录未保存检查声明」，不回填当前声明', () => {
  const { store, state } = scenario()
  store.write('demo', {
    parts: [
      '# 部分记录',
      '',
      `## [P1] 第 1 次 · ${AT}`,
      '',
      '- 状态：done',
      '',
      '### 摘要',
      '',
      '  做完了',
      '',
      '### 证据',
      '',
      '  - test：全绿',
      '',
      `## [P1] 第 1 次 · ${AT}`,
      '',
      '- 状态：accepted',
      '',
      '### 理由',
      '',
      '  检查全过：AC-1',
      '',
      '### 检查',
      '',
      '  - AC-1 通过：命令 check → 退出码 0（期望 0）',
      '    输出：ok',
      '',
    ].join('\n'),
  })

  const { project } = state.status()
  assert.equal(project.partStatus.P1, 'accepted')
  const latest = project.records.at(-1)
  assert.equal(latest.checks[0].snapshot, null, '旧记录没有快照就是 null，不拿当前声明填')

  const text = formatStatus(project)
  const section = text.slice(text.indexOf('最近一次检查'))
  assert.match(section, /AC-1 通过/)
  assert.match(section, /旧记录未保存检查声明/)
  assert.match(section, /旧记录没有保存当时的检查声明/)
  assert.doesNotMatch(section, /本次通过：检查证明的是/)
})

test('验收之后改声明并重批：旧记录保留旧快照，新验收写新快照', async () => {
  const { state, store } = approved({
    acceptance: checked(['能登录']),
    parts: [
      { title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '接后端', dependsOn: ['P1'], files: ['src/api.js'], evidence: 'test', covers: ['AC-1'] },
    ],
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => DONE_REPORT,
  })
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')

  const oldSnapshot = state.status().project.records.find((record) => record.status === 'accepted')
    .checks[0].snapshot
  assert.deepEqual(oldSnapshot, { kind: 'machine', ...APPROVED_CLAIMS })

  // 只改声明的字（命令不变），再按既有路径单独重新批准这一条。
  const before = store.read('demo').acceptance
  store.write('demo', {
    acceptance: before
      .replace(
        '- 证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）',
        '- 证明了什么：命令 check 重新跑过且退出码为 0（新声明）',
      )
      .replace(
        '- 没证明什么：没有覆盖命令 check 之外的其它行为',
        '- 没证明什么：仍然没覆盖界面交互（新声明）',
      ),
  })
  const reapproved = state.approveCriteria({ by: 'user', ids: ['AC-1'] })
  assert.equal(reapproved.ok, true, reapproved.problem)
  assert.equal(state.status().project.partStatus.P1, 'needs-reverify')

  assert.equal(state.nextPart().part.id, 'P1')
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')

  const accepted = state.status().project.records.filter((record) => record.status === 'accepted')
  assert.equal(accepted.length, 2)
  assert.deepEqual(accepted[0].checks[0].snapshot, {
    kind: 'machine',
    proves: '命令 check 的退出码是 0（本次假执行器固定通过）',
    notProves: '没有覆盖命令 check 之外的其它行为',
  })
  assert.deepEqual(accepted[1].checks[0].snapshot, {
    kind: 'machine',
    proves: '命令 check 重新跑过且退出码为 0（新声明）',
    notProves: '仍然没覆盖界面交互（新声明）',
  })

  // 旧记录里的旧声明原文还在，没有被新声明覆盖；新结果带新声明。
  const raw = store.read('demo').parts
  assert.match(raw, /\[声明\] 证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）/)
  assert.match(raw, /\[声明\] 证明了什么：命令 check 重新跑过且退出码为 0（新声明）/)
  assert.match(raw, /\[声明\] 没证明什么：仍然没覆盖界面交互（新声明）/)
})

test('改声明并重批后：只重验受影响的部分，新结果重新算通过，未受影响的部分保持通过', async () => {
  const clock = manualClock()
  const { store, state } = approved({
    now: clock.now,
    acceptance: checked(['能甲', '能乙']),
    parts: [
      { title: '做甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '做乙', files: ['b.js'], evidence: 'test', covers: ['AC-2'] },
    ],
    runCommand: () => ({ code: 0, output: 'ok' }),
    runChild: async () => DONE_REPORT,
  })
  await state.dispatchAll()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  assert.equal(state.verifyPart({ part: 'P2' }).verdict, 'accepted')
  const oldAccepted = state
    .status('demo')
    .project.records.find((record) => record.partId === 'P1' && record.status === 'accepted')

  clock.tick()
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '证明了什么：命令 check 的退出码是 0（本次假执行器固定通过）',
        '证明了什么：命令 check 的退出码是 0，且输出里有通过字样',
      ),
  })
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)
  let project = state.status('demo').project
  assert.equal(project.partStatus.P1, 'needs-reverify')
  assert.equal(project.partStatus.P2, 'accepted', '没改的标准所覆盖的部分保持原状')
  assert.equal(project.verified.has('P2'), true)

  clock.tick()
  assert.equal(state.nextPart().part.id, 'P1')
  await state.dispatchNext()
  project = state.status('demo').project
  assert.equal(project.partStatus.P1, 'done')
  assert.equal(project.verified.has('P1'), false, '重新派分后旧通过不再算当前通过')
  assert.equal(project.allPartsVerified, false)
  assert.match(
    state.acceptRun({ summary: '偷跑', evidence: ['test：ok'] }).problem,
    /没验收通过/,
    '重验途中不能拿旧通过去做收尾',
  )

  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
  project = state.status('demo').project
  assert.equal(project.partStatus.P1, 'accepted')
  assert.equal(project.verified.has('P1'), true)
  assert.equal(project.allPartsVerified, true)

  const accepted = project.records.filter(
    (record) => record.partId === 'P1' && record.status === 'accepted',
  )
  assert.equal(accepted.length, 2)
  assert.equal(accepted[0].checks[0].snapshot.proves, oldAccepted.checks[0].snapshot.proves)
  assert.equal(accepted[1].checks[0].snapshot.proves, '命令 check 的退出码是 0，且输出里有通过字样')
})
