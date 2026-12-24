import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createReader } from '../lib/read-state.js'
import { formatStatus } from '../lib/format.js'
import { projectDetail } from '../lib/panel-data.js'
import { memoryStore } from './memory-store.js'
import { checked, judged, overallCheck } from './fixtures.js'
import {
  REPORTS,
  approved,
  asLegacyProject,
  manualClock,
  stripStandardSection,
  writeRecords,
} from './world.js'

/**
 * 只读路径的不变量：读一个项目**只需要 store**。
 *
 * 它由 lib/read-state.js 的 createReader 装配，只拿 store 与三个配置项；
 * 写路径的注入（runChild / runCommand / fileHash / snapshot …）在这一层根本拿不到。
 */

test('只给 store 就能读出完整状态：裁决、记录、部分、验收标准都在', async () => {
  const { store, state } = approved({ report: REPORTS.pending })
  await state.dispatchNext({})

  const result = createReader({ store }).load({ project: 'demo' }, { allowAbandoned: true })

  assert.equal(result.ok, true, result.problem)
  assert.equal(result.project.slug, 'demo')
  assert.equal(result.project.decision.kind, 'confirm-part')
  assert.equal(result.project.parts.length, 1)
  assert.equal(result.project.records.length, 1)
  assert.equal(result.project.acceptance.length, 1)
  assert.equal(result.project.acceptanceStage.state, 'none')
})

test('读不出来的项目照常给可读的错误', () => {
  const reader = createReader({ store: memoryStore() })

  const missing = reader.load({ project: 'nope' }, { allowAbandoned: true })
  assert.equal(missing.ok, false)
  assert.match(missing.problem, /还没有项目|找不到/)

  assert.equal(reader.load({}, { allowAbandoned: true }).ok, false, '没有任何项目时要说清楚')
})

test('读模型只认 store：别的服务一个都不用给，缺 store 直接拒绝', () => {
  const { store } = approved({ report: REPORTS.pending })

  // 只有 read / listProjects 的 store 也能读 —— 这就是「只需要 store」的证明。
  const bare = {
    read: store.read,
    listProjects: store.listProjects,
  }
  assert.equal(createReader({ store: bare }).load({ project: 'demo' }, { allowAbandoned: true }).ok, true)

  assert.throws(() => createReader({}), /缺少 store/)
  assert.throws(() => createReader({ store: {} }), /缺少 store/)
})

// ── 旧项目（格式：2、没有检查声明）：读得出、看得见、格式不动 ─────

const DONE = { ok: true, report: REPORTS.done }

/** 已批准、已验收一个部分的新项目；要不要整体核对由 `verify` 决定。 */
function finished({ verify } = {}) {
  const clock = manualClock()
  const built = approved({
    now: clock.now,
    acceptance: checked(['能登录']),
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
    runChild: async () => DONE,
    runVerify: () => ({ ok: true, code: 0, output: 'ok' }),
    preRun: false,
    ...(verify ? { verify } : {}),
  })
  return { ...built, clock }
}

const FILLED_ACCEPTANCE = (raw) =>
  raw.replace(
    '- 允许空输出：是\n',
    '- 允许空输出：是\n- 证明了什么：命令 check 退出码为 0\n- 没证明什么：没覆盖命令 check 之外的行为\n',
  )

test('旧格式 2 项目：有/无 ## 标准、有/无整体核对，都读得出并标出缺声明，不要求迁移', async () => {
  for (const standard of [true, false]) {
    for (const overall of [true, false]) {
      const { store, state } = finished({ verify: overall ? overallCheck('check') : undefined })
      assert.equal((await state.dispatchNext()).ok, true)
      assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')

      asLegacyProject(store, 'demo', { standard, overall })

      const reader = createReader({ store })
      const loaded = reader.load({ project: 'demo' }, { allowAbandoned: true })
      assert.equal(loaded.ok, true, loaded.problem)
      const { project } = loaded
      const label = `standard=${standard} overall=${overall}`

      // 不是 v1：格式仍是 2，不需要迁移；原来的批准、部分通过都还在。
      assert.equal(project.legacy, false, label)
      assert.equal(project.formatVersion, 2, label)
      assert.equal(project.approved, true, label)
      assert.equal(project.phase, 'acceptance', label)
      assert.deepEqual(project.missingClaims, ['AC-1'], label)
      assert.deepEqual(project.pendingCriteria, [], `${label}：旧批准仍匹配，不算待批准`)
      assert.equal(project.verified.has('P1'), true, label)
      assert.equal(project.verifyMissingClaims, overall, label)
      assert.equal(project.verifyPending, false, `${label}：旧整体核对缺声明不撤销已批准计划`)
      assert.equal(project.decision.kind, null, label)

      const text = formatStatus(project)
      assert.match(text, /证明了什么：未声明证明范围（旧检查）/, label)
      assert.match(text, /没证明什么：未声明证明范围（旧检查）/, label)
      assert.match(text, /缺检查声明：AC-1/, label)
      assert.match(text, /approve-criteria/, label)
      if (overall) {
        assert.match(text, /整体核对还缺声明/, label)
        assert.match(text, /整体核对[\s\S]*未声明证明范围（旧检查）/, label)
      } else {
        assert.doesNotMatch(text, /整体核对/, label)
      }

      const detail = projectDetail(project)
      assert.deepEqual(detail.project.missingClaims, ['AC-1'], label)
      assert.equal(detail.criteria[0].pendingApproval, false, label)
      assert.deepEqual(
        detail.criteria[0].claims.map((claim) => [claim.text, claim.missing]),
        [
          ['未声明证明范围（旧检查）', true],
          ['未声明证明范围（旧检查）', true],
        ],
        label,
      )
      assert.equal(Boolean(detail.overallCheck), overall, label)
      if (overall) assert.equal(detail.overallCheck.missing, true, label)
    }
  }
})

test('旧项目没有 ## 标准，但检查已有声明：没有匹配批准记录就是待批准，挡住派分与验收', async () => {
  const clock = manualClock()
  const { store, state } = approved({
    now: clock.now,
    acceptance: checked(['能登录']),
    parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
    runChild: async () => DONE,
    preRun: false,
  })
  // 只删掉 `## 标准`：检查声明都还在，但没有任何检查批准记录。
  store.write('demo', { project: stripStandardSection(store.read('demo').project) })

  let { project } = state.status('demo')
  assert.deepEqual(project.missingClaims, [])
  assert.deepEqual(project.pendingCriteria, ['AC-1'], '带声明就必须有匹配的批准记录')
  assert.equal(project.approved, true)

  const next = state.nextPart()
  assert.equal(next.ok, false)
  assert.match(next.problem, /还没批准/)
  assert.match(next.problem, /AC-1/)
  assert.match(next.problem, /approve-criteria/)
  assert.equal((await state.dispatchAll()).ok, false)

  // 即使已经有一份候选完成回报，也不能先验收再补批。
  writeRecords(store, [{ partId: 'P1', status: 'done', summary: '做完了', evidence: ['test：全绿'] }])
  const verify = state.verifyPart({ part: 'P1' })
  assert.equal(verify.ok, false)
  assert.match(verify.problem, /还没批准/)
  assert.match(verify.problem, /AC-1/)
  assert.equal(state.status('demo').project.records.filter((r) => r.status !== 'done').length, 0)

  // 用户单独批准后才放行；批准前状态机没有写过任何检查批准记录。
  const approvedAgain = state.approveCriteria({ by: 'user' })
  assert.equal(approvedAgain.ok, true, approvedAgain.problem)
  assert.deepEqual(approvedAgain.ids, ['AC-1'])
  project = state.status('demo').project
  assert.deepEqual(project.pendingCriteria, [])
  assert.equal(project.checkApprovals.length, 1)
  assert.equal(project.checkApprovals[0].id, 'AC-1')
})

test('旧项目补齐前后读模型：缺声明 → 补写后待批准 → 批准后需重验；有/无 ## 标准 一致', async () => {
  for (const standard of [true, false]) {
    const { store, state, clock } = finished()
    assert.equal((await state.dispatchNext()).ok, true)
    assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')

    asLegacyProject(store, 'demo', { standard, overall: false })
    const label = `standard=${standard}`
    let project = state.status('demo').project
    assert.deepEqual(project.missingClaims, ['AC-1'], label)
    assert.deepEqual(project.pendingCriteria, [], label)
    assert.equal(project.partStatus.P1, 'accepted', label)

    // 主对话补写声明（不改验收标准正文）。
    clock.tick()
    store.write('demo', { acceptance: FILLED_ACCEPTANCE(store.read('demo').acceptance) })
    project = state.status('demo').project
    assert.deepEqual(project.missingClaims, [], label)
    assert.deepEqual(project.pendingCriteria, ['AC-1'], `${label}：补写后指纹变了，等批准`)
    assert.equal(project.partStatus.P1, 'accepted', `${label}：批准前旧结果还没被判失效`)
    assert.match(formatStatus(project), /待批准的检查：AC-1/, label)
    assert.equal(projectDetail(project).criteria[0].pendingApproval, true, label)

    // 用户逐条批准：覆盖它的旧通过部分变成「需重验」。
    clock.tick()
    assert.equal(state.approveCriteria({ by: 'user' }).ok, true, label)
    project = state.status('demo').project
    assert.deepEqual(project.pendingCriteria, [], label)
    assert.equal(project.partStatus.P1, 'needs-reverify', label)
    assert.equal(project.verified.has('P1'), false, label)
    assert.equal(project.phase, 'executing', label)
    assert.match(formatStatus(project), /按旧检查验过，需重验/, label)
    assert.equal(projectDetail(project).parts[0].statusLabel, '按旧检查验过，需重验', label)

    // 重新派分、重新验收：新结果带新声明快照，旧记录仍保留旧快照。
    clock.tick()
    assert.equal(state.nextPart().part.id, 'P1', label)
    assert.equal((await state.dispatchNext()).ok, true, label)
    clock.tick()
    assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted', label)
    project = state.status('demo').project
    assert.equal(project.verified.has('P1'), true, label)
    const accepted = project.records.filter((record) => record.status === 'accepted')
    assert.equal(accepted.length, 2, label)
    assert.equal(accepted[1].checks[0].snapshot.proves, '命令 check 退出码为 0', label)
    assert.equal(accepted[1].checks[0].snapshot.notProves, '没覆盖命令 check 之外的行为', label)
    assert.notDeepEqual(accepted[0].checks[0].snapshot, accepted[1].checks[0].snapshot, label)
  }
})

test('旧项目待确认的旧部分：缺声明时不能点头；补写并批准后旧待确认作废，重验后带新快照再确认', async () => {
  const clock = manualClock()
  const { store, state } = approved({
    now: clock.now,
    acceptance: judged(['界面好看']),
    parts: [{ title: '做界面', files: ['src/ui.js'], evidence: 'test', covers: ['AC-1'] }],
    runChild: async () => DONE,
    preRun: false,
  })
  await state.dispatchNext()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  asLegacyProject(store, 'demo', { standard: true, overall: false })

  // 补齐前：状态与面板都点名缺的是哪一条，确认卡带着这份缺失说明，但点头会被拒。
  let project = state.status('demo').project
  let detail = projectDetail(project)
  assert.equal(project.decision.kind, 'confirm-part')
  assert.deepEqual(project.decision.missingClaims, ['AC-1'])
  assert.deepEqual(detail.decision.missingClaims, ['AC-1'])
  assert.equal(detail.parts[0].status, 'needs-user-verification')
  assert.equal(detail.criteria[0].claims[0].text, '未写明请你看什么（旧检查）')
  const oldText = formatStatus(project)
  assert.match(oldText, /这块活覆盖的 AC-1 还是缺声明的旧检查/)
  assert.match(oldText, /不能按旧材料确认/)
  const refused = state.confirmPart({ by: 'user', part: 'P1' })
  assert.equal(refused.ok, false)
  assert.match(refused.problem, /旧检查/)
  assert.match(refused.problem, /AC-1/)
  assert.equal(state.status('demo').project.partStatus.P1, 'needs-user-verification')

  // 主对话补写声明、还没获批准：旧材料不能先点头，面板标出「待批准」。
  clock.tick()
  store.write('demo', {
    acceptance: store
      .read('demo')
      .acceptance.replace(
        '- 检查：判断型\n',
        '- 检查：判断型\n- 请你看什么：用户亲眼确认界面好看\n',
      ),
  })
  project = state.status('demo').project
  detail = projectDetail(project)
  assert.deepEqual(project.missingClaims, [])
  assert.deepEqual(project.pendingCriteria, ['AC-1'])
  assert.equal(detail.criteria[0].pendingApproval, true)
  assert.equal(project.decision.kind, 'confirm-part')
  assert.deepEqual(project.decision.missingClaims, [])
  assert.match(formatStatus(project), /待批准的检查：AC-1/)
  const stillRefused = state.confirmPart({ by: 'user', part: 'P1' })
  assert.equal(stillRefused.ok, false)
  assert.match(stillRefused.problem, /还没批准/)

  // 用户逐条批准：旧待确认材料作废，不再是「等你确认」，回到需重验。
  clock.tick()
  assert.equal(state.approveCriteria({ by: 'user', ids: ['AC-1'] }).ok, true)
  project = state.status('demo').project
  detail = projectDetail(project)
  assert.deepEqual(project.stalePending, ['P1'])
  assert.equal(project.partStatus.P1, 'needs-reverify')
  assert.equal(project.verified.has('P1'), false)
  assert.equal(project.phase, 'executing')
  assert.equal(project.decision.kind, null)
  assert.equal(detail.decision.kind, null)
  assert.equal(detail.parts[0].statusLabel, '按旧检查验过，需重验')
  assert.equal(detail.parts[0].stale, true)
  assert.match(formatStatus(project), /旧待确认结果已作废/)
  const staleRefused = state.confirmPart({ by: 'user', part: 'P1' })
  assert.equal(staleRefused.ok, false)
  assert.match(staleRefused.problem, /旧待确认结果已作废/)

  // 重新派分、重新验收：待确认材料带着新声明快照；确认后才算数。
  clock.tick()
  assert.equal(state.nextPart().part.id, 'P1')
  assert.equal((await state.dispatchNext()).ok, true)
  clock.tick()
  assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
  project = state.status('demo').project
  assert.equal(project.decision.kind, 'confirm-part')
  assert.equal(project.decision.checks[0].claims[0].text, '用户亲眼确认界面好看')
  assert.equal(project.decision.missingClaims.length, 0)
  assert.equal(state.confirmPart({ by: 'user', part: 'P1' }).ok, true)
  project = state.status('demo').project
  assert.equal(project.partStatus.P1, 'confirmed')
  assert.equal(project.verified.has('P1'), true)
  assert.deepEqual(project.stalePending, [])
})
