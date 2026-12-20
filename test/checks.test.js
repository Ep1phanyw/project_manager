import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  OLD_SNAPSHOT_TEXT,
  checkResultView,
  createChecks,
  overallResultView,
  snapshotOf,
} from '../lib/checks.js'

const command = (id, extra = {}) => ({
  id,
  text: id,
  check: { kind: 'command', command: 'node --test', expectExit: 0, allowEmptyOutput: true, output: '', ...extra },
})

const artifact = (id, extra = {}) => ({
  id,
  text: id,
  check: { kind: 'artifact', path: 'dist/app.js', match: '', ...extra },
})

const judged = (id) => ({ id, text: id, check: { kind: 'judgement' } })

test('命令检查：退出码对上就算过，明细里带命令与退出码', () => {
  const checks = createChecks({ runCommand: () => ({ code: 0, output: 'ok' }) })

  const result = checks.run([command('AC-1')], '部分 P1')

  assert.deepEqual(result.failures, [])
  assert.equal(result.checks[0].ok, true)
  assert.match(result.checks[0].detail, /命令 node --test → 退出码 0（期望 0）/)
})

test('命令检查：退出码不对、或输出没匹配，都算不过', () => {
  const wrongCode = createChecks({ runCommand: () => ({ code: 1, output: 'boom' }) })
  const failed = wrongCode.run([command('AC-1')], '部分 P1')
  assert.equal(failed.checks[0].ok, false)
  assert.match(failed.checks[0].detail, /退出码 1（期望 0）/)
  assert.match(failed.checks[0].detail, /输出：boom/)

  const wrongOutput = createChecks({ runCommand: () => ({ code: 0, output: '全绿' }) })
  const missed = wrongOutput.run([command('AC-1', { output: '12 passed' })], '部分 P1')
  assert.equal(missed.checks[0].ok, false)
  assert.match(missed.checks[0].detail, /输出没匹配/)
})

test('产物检查：在不在、内容匹配不匹配', () => {
  const present = createChecks({ readFile: () => 'hello login' })
  assert.equal(present.run([artifact('AC-1')], '收尾验收').checks[0].ok, true)

  const missing = createChecks({ readFile: () => null })
  const gone = missing.run([artifact('AC-1')], '收尾验收')
  assert.equal(gone.checks[0].ok, false)
  assert.match(gone.checks[0].detail, /不在/)

  const mismatched = createChecks({ readFile: () => '别的内容' })
  const wrong = mismatched.run([artifact('AC-1', { match: 'login' })], '收尾验收')
  assert.equal(wrong.checks[0].ok, false)
  assert.match(wrong.checks[0].detail, /内容匹配没通过/)
})

test('判断型不执行，单独标出来', () => {
  let called = 0
  const checks = createChecks({
    runCommand: () => {
      called += 1
      return { code: 0, output: '' }
    },
    readFile: () => {
      called += 1
      return ''
    },
  })

  const result = checks.run([judged('AC-1')], '部分 P1')

  assert.equal(called, 0, '判断型不该碰执行器')
  assert.deepEqual(result.judgements.map((item) => item.id), ['AC-1'])
  assert.deepEqual(result.failures, [])
})

test('缺执行器时明说，而不是判过或判不过', () => {
  const noRunner = createChecks()
  assert.match(noRunner.run([command('AC-1')], '部分 P1').problem, /命令执行器/)

  const noReader = createChecks()
  assert.match(noReader.run([artifact('AC-1')], '收尾验收').problem, /读文件的通道/)
})

test('没有任何标准可跑时说清楚是哪一层', () => {
  const checks = createChecks({ runCommand: () => ({ code: 0, output: '' }) })

  assert.match(checks.run([], '部分 P1').problem, /部分 P1/)
  assert.match(checks.run([], '收尾验收').problem, /收尾验收/)
})

test('空输出且没声明允许 → 判不过，理由说清楚', () => {
  const checks = createChecks({ runCommand: () => ({ code: 0, output: '   ' }) })
  const bare = { id: 'AC-1', text: 'AC-1', check: { kind: 'command', command: 'true', expectExit: 0 } }

  const result = checks.run([bare], '部分 P1')

  assert.equal(result.checks[0].ok, false)
  assert.match(result.checks[0].detail, /输出为空/)
})

test('输出说零个用例通过 → 退出码再漂亮也不算过', () => {
  for (const output of ['# pass 0\n# fail 0', 'Tests: 0 passing', '0 passed in 0.1s', 'no tests to run']) {
    const checks = createChecks({ runCommand: () => ({ code: 0, output }) })
    const result = checks.run([command('AC-1')], '部分 P1')
    assert.equal(result.checks[0].ok, false, `应判不过：${output}`)
  }
})

test('正常的通过输出不会被零用例规则误伤', () => {
  const checks = createChecks({ runCommand: () => ({ code: 0, output: '# pass 12\n# fail 0' }) })
  const result = checks.run([command('AC-1')], '部分 P1')

  assert.equal(result.checks[0].ok, true)
})

test('命令输出只留尾巴，不把几千行塞进记录', () => {
  const lines = Array.from({ length: 40 }, (_, index) => `第 ${index + 1} 行`)
  const checks = createChecks({ runCommand: () => ({ code: 0, output: lines.join('\n') }) })

  const detail = checks.run([command('AC-1')], '部分 P1').checks[0].detail

  assert.doesNotMatch(detail, /第 1 行/, '前 28 行不该出现')
  assert.match(detail, /第 40 行/)
})

// ── 检查声明快照与结果视图 ───────────────────────────────────

const withClaims = (id, extra = {}) => ({
  id,
  text: id,
  check: {
    kind: 'command',
    command: 'node --test',
    expectExit: 0,
    allowEmptyOutput: true,
    proves: 'node --test 退出码 0 且输出 ok',
    notProves: '没验证界面交互',
    ...extra,
  },
})

test('每条检查结果都带着这一刻的声明快照：命令 / 产物 / 判断型各按自己的形状', () => {
  const checks = createChecks({
    runCommand: () => ({ code: 0, output: 'ok' }),
    readFile: () => 'hello',
  })

  const commandResult = checks.run([withClaims('AC-1')], '部分 P1').checks[0]
  assert.deepEqual(commandResult.snapshot, {
    kind: 'machine',
    proves: 'node --test 退出码 0 且输出 ok',
    notProves: '没验证界面交互',
  })

  const artifactResult = checks.run(
    [
      {
        id: 'AC-2',
        text: 'AC-2',
        check: {
          kind: 'artifact',
          path: 'dist/app.js',
          proves: 'dist/app.js 在且含 hello',
          notProves: '没证明它能启动',
        },
      },
    ],
    '部分 P1',
  ).checks[0]
  assert.deepEqual(artifactResult.snapshot, {
    kind: 'machine',
    proves: 'dist/app.js 在且含 hello',
    notProves: '没证明它能启动',
  })

  const judgedResult = checks.run(
    [
      {
        id: 'AC-3',
        text: 'AC-3',
        check: { kind: 'judgement', lookFor: '打开面板看布局是否顺眼' },
      },
    ],
    '部分 P1',
  ).checks[0]
  assert.equal(judgedResult.judged, true)
  assert.deepEqual(judgedResult.snapshot, {
    kind: 'judgement',
    lookFor: '打开面板看布局是否顺眼',
  })

  // 快照只抄声明原文，不从执行输出里拼。
  assert.deepEqual(snapshotOf(withClaims('AC-1').check), commandResult.snapshot)
})

test('结果视图区分三种说法：通过说证明了什么，不通过说本次没有证明它，判断型只提示看什么', () => {
  const passing = createChecks({ runCommand: () => ({ code: 0, output: 'ok' }) })
    .run([withClaims('AC-1')], '部分 P1')
    .checks[0]
  const passedView = checkResultView(passing)
  assert.equal(passedView.state, 'passed')
  assert.equal(passedView.stateLabel, '通过')
  assert.equal(passedView.oldSnapshot, false)
  assert.deepEqual(
    passedView.claims.map((claim) => [claim.label, claim.text]),
    [
      ['证明了什么', 'node --test 退出码 0 且输出 ok'],
      ['没证明什么', '没验证界面交互'],
    ],
  )
  assert.match(passedView.note, /本次通过/)
  assert.doesNotMatch(passedView.note, /没有证明它/)

  const failing = createChecks({ runCommand: () => ({ code: 1, output: 'boom' }) })
    .run([withClaims('AC-1')], '部分 P1')
    .checks[0]
  const failedView = checkResultView(failing)
  assert.equal(failedView.state, 'failed')
  assert.equal(failedView.stateLabel, '不通过')
  // 失败时不能把「证明了什么」摆成已成立：标签改说「当时打算证明什么」，原文照登。
  assert.deepEqual(
    failedView.claims.map((claim) => [claim.label, claim.text]),
    [
      ['当时打算证明什么', 'node --test 退出码 0 且输出 ok'],
      ['没证明什么', '没验证界面交互'],
    ],
  )
  assert.match(failedView.note, /本次未通过，因此没有证明它/)
  assert.equal(
    failedView.claims.some((claim) => claim.label === '证明了什么'),
    false,
  )

  const judged = createChecks()
    .run(
      [
        {
          id: 'AC-2',
          text: 'AC-2',
          check: { kind: 'judgement', lookFor: '打开面板看布局是否顺眼' },
        },
      ],
      '部分 P1',
    )
    .checks[0]
  const judgedView = checkResultView(judged)
  assert.equal(judgedView.state, 'judged')
  assert.equal(judgedView.stateLabel, '待你确认')
  assert.deepEqual(
    judgedView.claims.map((claim) => [claim.label, claim.text]),
    [['请你看什么', '打开面板看布局是否顺眼']],
  )
  assert.match(judgedView.note, /不算机械通过/)
  assert.doesNotMatch(judgedView.stateLabel, /通过/)
})

test('旧记录没有快照：标「旧记录未保存检查声明」，不拿当前声明补', () => {
  const view = checkResultView({
    id: 'AC-1',
    ok: true,
    detail: '命令 node --test → 退出码 0（期望 0）\n输出：ok',
  })

  assert.equal(view.oldSnapshot, true)
  assert.equal(view.stateLabel, '通过')
  assert.deepEqual(
    view.claims.map((claim) => [claim.label, claim.text]),
    [['检查声明', OLD_SNAPSHOT_TEXT]],
  )
  assert.match(view.note, /旧记录没有保存当时的检查声明/)
  assert.doesNotMatch(view.note, /本次通过/)
})

test('旧检查本身缺声明（补齐前被验过）：快照里照实标旧检查，不冒充证明了什么', () => {
  const passed = checkResultView({
    id: 'AC-1',
    ok: true,
    detail: '命令 check → 退出码 0（期望 0）',
    snapshot: { kind: 'machine', proves: '', notProves: '' },
  })
  assert.equal(passed.oldSnapshot, false, '这次验收确实存了快照，只是检查本身没声明')
  assert.deepEqual(
    passed.claims.map((claim) => [claim.label, claim.text, claim.missing]),
    [
      ['证明了什么', '未声明证明范围（旧检查）', true],
      ['没证明什么', '未声明证明范围（旧检查）', true],
    ],
  )
  assert.match(passed.note, /当时没有声明证明范围（旧检查）/)
  assert.doesNotMatch(passed.note, /本次通过：检查证明的是/)

  const failed = checkResultView({
    id: 'AC-1',
    ok: false,
    detail: '命令 check → 退出码 1（期望 0）',
    snapshot: { kind: 'machine', proves: '', notProves: '' },
  })
  assert.match(failed.note, /本次未通过，因此没有证明它/)
  assert.match(failed.note, /没有声明证明范围/)

  const judgedOld = checkResultView({
    id: 'AC-2',
    ok: true,
    judged: true,
    detail: '判断型：留给你亲眼判断',
    snapshot: { kind: 'judgement', lookFor: '' },
  })
  assert.match(judgedOld.note, /没写明请你看什么（旧检查）/)
  assert.match(judgedOld.note, /不能当成机械通过/)
})

test('整体核对的结果视图：命令、退出码与两项声明，且不冒充 AC 检查', () => {
  const view = overallResultView({
    command: 'node test/run.js',
    ok: true,
    code: 0,
    snapshot: {
      kind: 'machine',
      proves: 'node test/run.js 退出码 0',
      notProves: '没验证真实界面',
    },
  })

  assert.equal(view.id, '整体核对')
  assert.equal(view.command, 'node test/run.js')
  assert.equal(view.code, 0)
  assert.equal(view.stateLabel, '通过')
  assert.deepEqual(
    view.claims.map((claim) => [claim.label, claim.text]),
    [
      ['证明了什么', 'node test/run.js 退出码 0'],
      ['没证明什么', '没验证真实界面'],
    ],
  )
  assert.match(view.detail, /命令 node test\/run\.js → 退出码 0（通过）/)
  assert.equal(overallResultView(null), null)

  // 旧记录缺整体核对快照：明说旧记录，不用当前声明填。
  const oldView = overallResultView({ command: 'node test/run.js', ok: true, code: 0 })
  assert.equal(oldView.oldSnapshot, true)
  assert.equal(oldView.claims[0].text, OLD_SNAPSHOT_TEXT)
})
