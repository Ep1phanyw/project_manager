import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  PANEL_PREFIX,
  createAwaitingApi,
  createDiagApi,
  createDoctorApi,
  createGateHandler,
  createPanelApi,
  registerPanelRoutesOn,
} from '../lib/panel-routes.js'
import { doctorReportForWorkspace, registerPanelRoutes } from '../lib/host.js'
import { createProjectState } from '../lib/project-state.js'
import { createFsStore } from '../lib/store.js'
import { checked, judged, overallCheck } from './fixtures.js'
import { REVIEW, asLegacyProject, manualClock } from './world.js'

/** 绝对路径要按平台取：CI 跑在 Linux 上，`C:\work` 在那边不是绝对路径。 */
const WORKSPACE = process.platform === 'win32' ? 'C:\\work' : '/work'

function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-panel-'))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function makeProject(dir, name) {
  const state = createProjectState({
    store: createFsStore(join(dir, '.scratch')),
    runCommand: () => ({ code: 0, output: 'ok' }),
  })
  const result = state.startProject({ name, goal: '做点事', acceptance: judged(['能看见']) })
  assert.equal(result.ok, true, result.problem)
  return result.slug
}

async function call(api, path, { method = 'GET' } = {}) {
  const response = await api.handle(new Request(`http://local${path}`, { method }))
  return { status: response.status, body: await response.json() }
}

/** 同源写请求：面板的裁决入口只收 POST + JSON。 */
async function postGate(api, payload) {
  const response = await api.handle(
    new Request(`http://local${PANEL_PREFIX}/gate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
  return { status: response.status, body: await response.json() }
}

// ── /diag：浏览器半的自检上报，排查「提示点不亮」用 ─────────

test('/diag 收下客户端的自检，并读得回来', async () => {
  const api = createDiagApi()

  await call(api, `${PANEL_PREFIX}/diag?event=watch-start&paths=0`)
  await call(api, `${PANEL_PREFIX}/diag?event=scan&result=ok&waiting=1&total=9`)

  const { status, body } = await call(api, `${PANEL_PREFIX}/diag`)

  assert.equal(status, 200)
  assert.equal(body.event, undefined)
  assert.deepEqual(
    body.events.map((item) => item.event),
    ['watch-start', 'scan'],
  )
  assert.deepEqual(body.events[1].detail, { result: 'ok', waiting: '1', total: '9' })
})

// ── /awaiting：告诉浏览器「哪些工作区有项目在等」────────────

test('/awaiting 汇总哪些工作区在等，浏览器不必自己猜工作区', async () => {
  const api = createAwaitingApi({
    listWorkspaces: () => [
      { path: 'D:\\work\\a', title: '甲' },
      { path: 'D:\\work\\b', title: '乙' },
      { title: '没有路径的' },
    ],
    waitingInWorkspace: (path) => path.endsWith('a'),
  })

  const { status, body } = await call(api, `${PANEL_PREFIX}/awaiting`)

  assert.equal(status, 200)
  assert.deepEqual(body.workspaces, [
    { path: 'D:\\work\\a', title: '甲', waiting: true },
    { path: 'D:\\work\\b', title: '乙', waiting: false },
  ])
})

test('/awaiting 读不动工作区注册表时给空清单，不报错', async () => {
  const api = createAwaitingApi({
    listWorkspaces: () => {
      throw new Error('没有注册表')
    },
    waitingInWorkspace: () => true,
  })

  const { status, body } = await call(api, `${PANEL_PREFIX}/awaiting`)

  assert.equal(status, 200)
  assert.deepEqual(body, { ok: true, workspaces: [], unsupported: true })
})

test('/awaiting 只读：非 GET 回 405', async () => {
  const api = createAwaitingApi({ listWorkspaces: () => [], waitingInWorkspace: () => false })

  const response = await api.handle(
    new Request(`http://local${PANEL_PREFIX}/awaiting`, { method: 'POST' }),
  )

  assert.equal(response.status, 405)
})

test('缺 workspace 参数时是协议错误，不是空列表', async () => {
  const { status, body } = await call(createPanelApi(), `${PANEL_PREFIX}/projects`)
  assert.equal(status, 400)
  assert.equal(body.ok, false)
  assert.match(body.problem, /workspace/)
})

test('相对路径被拒 —— 只接受工作区绝对路径', async () => {
  const api = createPanelApi()
  const { status, body } = await call(api, `${PANEL_PREFIX}/projects?workspace=.%2Fsomewhere`)
  assert.equal(status, 400)
  assert.match(body.problem, /绝对路径/)
})

test('列表行与详情都带宿主算好的文案与裁决，不再自带 pending / final', async () => {
  const { dir, cleanup } = temp()
  try {
    const slug = makeProject(dir, 'demo')
    const api = createPanelApi()

    const list = await call(api, `${PANEL_PREFIX}/projects?workspace=${encodeURIComponent(dir)}`)
    assert.equal(list.status, 200)
    assert.equal(list.body.projects[0].phaseLabel, '规划')

    const detail = await call(
      api,
      `${PANEL_PREFIX}/project?workspace=${encodeURIComponent(dir)}&name=${encodeURIComponent(slug)}`,
    )
    assert.equal(detail.status, 200)
    assert.deepEqual(detail.body.decision, { kind: null, alsoWaiting: 0 })
    assert.deepEqual(detail.body.acceptanceStage, { state: 'none' })
    // 面板标准区直接带检查声明原文。
    assert.deepEqual(detail.body.criteria[0].claims, [
      {
        key: 'lookFor',
        label: '请你看什么',
        text: '请用户亲眼确认「能看见」是否成立',
        missing: false,
      },
    ])
    // 这两样是旧的第二份推导，删掉之后不该再从线上回魂。
    assert.equal(detail.body.pending, undefined)
    assert.equal(detail.body.final, undefined)
  } finally {
    cleanup()
  }
})

test('待确认部分作废后：面板不再给确认卡，同源 confirmPart 拒绝旧材料，重验后可再确认', async () => {
  const { dir, cleanup } = temp()
  try {
    const clock = manualClock()
    const store = createFsStore(join(dir, '.scratch'))
    const state = createProjectState({
      store,
      now: clock.now,
      runCommand: () => ({ code: 0, output: 'ok' }),
      runChild: async () => ({
        ok: true,
        report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
      }),
    })
    state.startProject({ name: 'demo', goal: '把界面做出来', acceptance: judged(['界面好看']) })
    state.submitPlan({
      parts: [{ title: '做界面', files: ['src/ui.js'], evidence: 'test', covers: ['AC-1'] }],
    })
    state.approvePlan({ by: 'user' })
    await state.dispatchNext()
    assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')

    const api = createPanelApi({ createState: () => state })
    const detailUrl = `${PANEL_PREFIX}/project?workspace=${encodeURIComponent(dir)}&name=demo`
    let detail = await call(api, detailUrl)
    assert.equal(detail.body.decision.kind, 'confirm-part')
    assert.equal(detail.body.parts[0].stale, false)

    clock.tick()
    const acceptanceFile = join(dir, '.scratch', 'demo', 'acceptance.md')
    writeFileSync(
      acceptanceFile,
      readFileSync(acceptanceFile, 'utf8').replace(
        '请用户亲眼确认「界面好看」是否成立',
        '请用户亲眼确认「界面好看」且重点突出',
      ),
      'utf8',
    )
    const approved = await postGate(api, {
      workspace: dir,
      name: 'demo',
      gate: 'approveCriteria',
      ids: ['AC-1'],
    })
    assert.equal(approved.status, 200)
    assert.equal(approved.body.ok, true, approved.body.problem)

    detail = await call(api, detailUrl)
    assert.equal(detail.body.decision.kind, null)
    assert.equal(detail.body.parts[0].status, 'needs-reverify')
    assert.equal(detail.body.parts[0].stale, true)
    assert.deepEqual(detail.body.project.stalePending, ['P1'])

    const refused = await postGate(api, {
      workspace: dir,
      name: 'demo',
      gate: 'confirmPart',
      part: 'P1',
    })
    assert.equal(refused.status, 200)
    assert.equal(refused.body.ok, false)
    assert.match(refused.body.problem, /旧待确认结果已作废/)
    assert.match(refused.body.problem, /重新派分并验收/)
    assert.equal(state.status('demo').project.partStatus.P1, 'needs-reverify', '拒绝不改状态')

    clock.tick()
    assert.equal(state.nextPart().part.id, 'P1')
    await state.dispatchNext()
    assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
    detail = await call(api, detailUrl)
    assert.equal(detail.body.decision.kind, 'confirm-part')
    assert.equal(detail.body.parts[0].stale, false)

    const confirmed = await postGate(api, {
      workspace: dir,
      name: 'demo',
      gate: 'confirmPart',
      part: 'P1',
    })
    assert.equal(confirmed.status, 200)
    assert.equal(confirmed.body.ok, true, confirmed.body.problem)
    assert.equal(state.status('demo').project.verified.has('P1'), true)
  } finally {
    cleanup()
  }
})

test('收尾旧结果作废后：面板不再给确认卡，同源 acceptProject 拒绝旧结果，重跑后可再确认', async () => {
  const { dir, cleanup } = temp()
  try {
    const clock = manualClock()
    const store = createFsStore(join(dir, '.scratch'))
    const state = createProjectState({
      store,
      now: clock.now,
      runCommand: () => ({ code: 0, output: 'ok' }),
      runChild: async () => ({
        ok: true,
        report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
      }),
      runVerify: () => ({ ok: true, code: 0, output: 'ok' }),
    })
    state.startProject({
      name: 'demo',
      goal: '把登录做出来',
      acceptance: checked(['能登录']),
      verify: overallCheck('check'),
    })
    state.submitPlan({
      parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
    })
    state.approvePlan({ by: 'user' })
    await state.dispatchNext()
    assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'accepted')
    assert.equal(state.acceptRun({ summary: '逐条跑过', evidence: ['test：全绿'] }).ok, true)

    const api = createPanelApi({ createState: () => state })
    const detailUrl = `${PANEL_PREFIX}/project?workspace=${encodeURIComponent(dir)}&name=demo`
    let detail = await call(api, detailUrl)
    assert.equal(detail.body.decision.kind, 'confirm-acceptance')

    clock.tick()
    const projectFile = join(dir, '.scratch', 'demo', 'project.md')
    writeFileSync(
      projectFile,
      readFileSync(projectFile, 'utf8').replace(
        '没证明什么：没有覆盖这条整体核对之外的其它行为',
        '没证明什么：没验证真实浏览器里的点击',
      ),
      'utf8',
    )
    const reapproved = await postGate(api, {
      workspace: dir,
      name: 'demo',
      gate: 'approvePlan',
    })
    assert.equal(reapproved.status, 200)
    assert.equal(reapproved.body.ok, true, reapproved.body.problem)

    detail = await call(api, detailUrl)
    assert.equal(detail.body.decision.kind, null)
    assert.equal(detail.body.project.acceptanceStale, true)
    assert.equal(detail.body.acceptanceStage.state, 'needs-run')
    assert.equal(detail.body.acceptanceStage.stale, true)
    assert.equal(detail.body.parts[0].status, 'accepted')

    const refused = await postGate(api, {
      workspace: dir,
      name: 'demo',
      gate: 'acceptProject',
    })
    assert.equal(refused.status, 200)
    assert.equal(refused.body.ok, false)
    assert.match(refused.body.problem, /旧结果已作废/)
    assert.equal(state.status('demo').project.allDone, false)

    clock.tick()
    assert.equal(state.acceptRun({ summary: '重跑过了', evidence: ['test：全绿'] }).ok, true)
    detail = await call(api, detailUrl)
    assert.equal(detail.body.decision.kind, 'confirm-acceptance')
    assert.equal(detail.body.project.acceptanceStale, false)

    const confirmed = await postGate(api, {
      workspace: dir,
      name: 'demo',
      gate: 'acceptProject',
    })
    assert.equal(confirmed.status, 200)
    assert.equal(confirmed.body.ok, true, confirmed.body.problem)
    assert.equal(state.status('demo').project.allDone, true)
  } finally {
    cleanup()
  }
})

test('旧项目待确认部分：面板读模型与同源写入口在补齐前后都说清缺声明 / 待批准 / 需重验', async () => {
  const { dir, cleanup } = temp()
  try {
    const clock = manualClock()
    const store = createFsStore(join(dir, '.scratch'))
    const state = createProjectState({
      store,
      now: clock.now,
      runCommand: () => ({ code: 0, output: 'ok' }),
      runChild: async () => ({
        ok: true,
        report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
      }),
    })
    state.startProject({ name: 'demo', goal: '把界面做出来', acceptance: judged(['界面好看']) })
    state.submitPlan({
      parts: [{ title: '做界面', files: ['src/ui.js'], evidence: 'test', covers: ['AC-1'] }],
    })
    assert.equal(state.approvePlan({ by: 'user' }).ok, true)
    await state.dispatchNext()
    assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')

    // 升级后的旧项目：验收标准没有声明，旧批准指纹仍对得上，格式仍是 2。
    asLegacyProject(store, 'demo', { standard: true, overall: false })

    const api = createPanelApi({ createState: () => state })
    const detailUrl = `${PANEL_PREFIX}/project?workspace=${encodeURIComponent(dir)}&name=demo`
    let detail = await call(api, detailUrl)
    assert.equal(detail.body.ok, true, detail.body.problem)
    assert.deepEqual(detail.body.project.missingClaims, ['AC-1'])
    assert.equal(detail.body.criteria[0].pendingApproval, false)
    assert.deepEqual(
      detail.body.criteria[0].claims.map((claim) => [claim.text, claim.missing]),
      [['未写明请你看什么（旧检查）', true]],
    )
    assert.equal(detail.body.decision.kind, 'confirm-part')
    assert.deepEqual(detail.body.decision.missingClaims, ['AC-1'])
    assert.deepEqual(detail.body.decision.checks[0].claims.map((claim) => claim.missing), [false])

    // 补齐前不能点头：同源 confirmPart 被拒，点名缺声明与下一步，parts.md 一字不改。
    const partsFile = join(dir, '.scratch', 'demo', 'parts.md')
    const partsBefore = readFileSync(partsFile, 'utf8')
    const refused = await postGate(api, {
      workspace: dir,
      name: 'demo',
      gate: 'confirmPart',
      part: 'P1',
    })
    assert.equal(refused.status, 200)
    assert.equal(refused.body.ok, false)
    assert.match(refused.body.problem, /旧检查/)
    assert.match(refused.body.problem, /AC-1/)
    assert.match(refused.body.problem, /approve-criteria/)
    assert.equal(readFileSync(partsFile, 'utf8'), partsBefore, '拒绝不写盘')

    // 主对话补写声明（不改验收标准正文）：面板标出这一条待批准；还没批准也不能点头。
    clock.tick()
    const acceptanceFile = join(dir, '.scratch', 'demo', 'acceptance.md')
    writeFileSync(
      acceptanceFile,
      readFileSync(acceptanceFile, 'utf8').replace(
        '- 检查：判断型\n',
        '- 检查：判断型\n- 请你看什么：用户亲眼确认界面好看\n',
      ),
      'utf8',
    )
    detail = await call(api, detailUrl)
    assert.deepEqual(detail.body.project.missingClaims, [])
    assert.equal(detail.body.criteria[0].pendingApproval, true)
    assert.equal(detail.body.decision.kind, 'confirm-part')
    assert.deepEqual(detail.body.decision.missingClaims, [])
    const pendingRefused = await postGate(api, {
      workspace: dir,
      name: 'demo',
      gate: 'confirmPart',
      part: 'P1',
    })
    assert.equal(pendingRefused.body.ok, false)
    assert.match(pendingRefused.body.problem, /还没批准/)

    // 同源 approveCriteria 收下声明：回执摊开新声明，面板回到「需重验」；旧待确认不能再确认。
    clock.tick()
    const approved = await postGate(api, {
      workspace: dir,
      name: 'demo',
      gate: 'approveCriteria',
      ids: ['AC-1'],
    })
    assert.equal(approved.status, 200)
    assert.equal(approved.body.ok, true, approved.body.problem)
    assert.match(approved.body.text, /请你看什么：用户亲眼确认界面好看/)
    detail = await call(api, detailUrl)
    assert.equal(detail.body.decision.kind, null)
    assert.equal(detail.body.parts[0].status, 'needs-reverify')
    assert.equal(detail.body.parts[0].stale, true)
    assert.equal(detail.body.parts[0].statusLabel, '按旧检查验过，需重验')
    assert.deepEqual(detail.body.project.stalePending, ['P1'])
    const staleRefused = await postGate(api, {
      workspace: dir,
      name: 'demo',
      gate: 'confirmPart',
      part: 'P1',
    })
    assert.equal(staleRefused.body.ok, false)
    assert.match(staleRefused.body.problem, /旧待确认结果已作废/)

    // 重新派分、重新验收、再同源确认：拿到带新声明快照的结果才算数。
    clock.tick()
    assert.equal(state.nextPart().part.id, 'P1')
    await state.dispatchNext()
    clock.tick()
    assert.equal(state.verifyPart({ part: 'P1' }).verdict, 'needs-user-verification')
    detail = await call(api, detailUrl)
    assert.equal(detail.body.decision.kind, 'confirm-part')
    assert.equal(detail.body.decision.checks[0].claims[0].text, '用户亲眼确认界面好看')
    assert.deepEqual(detail.body.decision.missingClaims, [])
    const confirmed = await postGate(api, {
      workspace: dir,
      name: 'demo',
      gate: 'confirmPart',
      part: 'P1',
    })
    assert.equal(confirmed.body.ok, true, confirmed.body.problem)
    assert.equal(state.status('demo').project.verified.has('P1'), true)
  } finally {
    cleanup()
  }
})

test('给定工作区路径返回该工作区的项目列表', async () => {
  const { dir, cleanup } = temp()
  try {
    makeProject(dir, 'demo')
    const api = createPanelApi()

    const { status, body } = await call(
      api,
      `${PANEL_PREFIX}/projects?workspace=${encodeURIComponent(dir)}`,
    )

    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.deepEqual(
      body.projects.map((item) => [item.slug, item.name, item.phase, item.ok]),
      [['demo', 'demo', 'planning', true]],
    )
  } finally {
    cleanup()
  }
})

test('工作区不存在时仍回 200，理由在 payload 里（面板要能读出来）', async () => {
  const { dir, cleanup } = temp()
  try {
    const missing = join(dir, 'gone')
    const { status, body } = await call(
      createPanelApi(),
      `${PANEL_PREFIX}/projects?workspace=${encodeURIComponent(missing)}`,
    )

    assert.equal(status, 200)
    assert.equal(body.ok, false)
    assert.match(body.problem, /工作区不存在/)
  } finally {
    cleanup()
  }
})

test('读路径只接受 GET：其它方法 405，POST 只留给裁决路径', async () => {
  const api = createPanelApi()
  for (const method of ['PUT', 'DELETE', 'PATCH']) {
    const { status } = await call(api, `${PANEL_PREFIX}/projects`, { method })
    assert.equal(status, 405, method)
  }

  const posted = await call(api, `${PANEL_PREFIX}/projects`, { method: 'POST' })
  assert.equal(posted.status, 404)
})

test('不存在的面板路由是 404，并说明是哪条', async () => {
  const { status, body } = await call(createPanelApi(), `${PANEL_PREFIX}/nope`)
  assert.equal(status, 404)
  assert.match(body.problem, /nope/)
})

test('路由只读：读取入口被调用一次、参数只有 workspace', async () => {
  const seen = []
  const api = createPanelApi({
    createReader: (input) => {
      seen.push(input)
      return { list: () => ({ ok: true, projects: [] }) }
    },
  })

  await call(api, `${PANEL_PREFIX}/projects?workspace=${encodeURIComponent(WORKSPACE)}`)

  assert.deepEqual(seen, [{ workspace: WORKSPACE }])
})

/** 裁决请求：默认同源，方便只测业务分支。 */
async function gate(api, { origin = 'http://local', host = 'local', body, path = `${PANEL_PREFIX}/gate` }) {
  const headers = { 'content-type': 'application/json' }
  if (origin !== null) headers.origin = origin
  if (host !== null) headers.host = host

  const response = await api.handle(
    new Request(`http://local${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body ?? {}),
    }),
  )
  return { status: response.status, body: await response.json() }
}

function fakeState(overrides = {}) {
  const calls = []
  const api = createPanelApi({
    notify: overrides.notify,
    createState: ({ workspace }) => ({
      workspace,
      approvePlan: (input) => {
        calls.push(['approvePlan', input])
        return overrides.approve ?? { ok: true }
      },
      rejectPlan: (input) => {
        calls.push(['rejectPlan', input])
        return overrides.reject ?? { ok: true }
      },
      confirmPart: (input) => {
        calls.push(['confirmPart', input])
        return overrides.confirm ?? { ok: true, part: { id: 'P1' } }
      },
      declinePart: (input) => {
        calls.push(['declinePart', input])
        return overrides.declinePart ?? { ok: true, part: { id: 'P1' } }
      },
      declineAcceptance: (input) => {
        calls.push(['declineAcceptance', input])
        return overrides.declineAcceptance ?? { ok: true }
      },
      acceptProject: (input) => {
        calls.push(['acceptProject', input])
        return overrides.accept ?? { ok: true }
      },
      resolvePart: (input) => {
        calls.push(['resolvePart', input])
        return overrides.resolvePart ?? { ok: true, part: { id: input?.part ?? 'P1' } }
      },
      // 详情页「更多操作」的五个维护动作。
      abandonProject: (input) => {
        calls.push(['abandonProject', input])
        return overrides.abandon ?? { ok: true }
      },
      reopenCriteria: (input) => {
        calls.push(['reopenCriteria', input])
        return overrides.criteria ?? { ok: true, count: 2 }
      },
      reopenContract: (input) => {
        calls.push(['reopenContract', input])
        return overrides.contract ?? { ok: true, count: 1 }
      },
      approveCriteria: (input) => {
        calls.push(['approveCriteria', input])
        return overrides.approveCriteria ?? { ok: true, ids: input?.ids ?? ['AC-1'] }
      },
      migrateProject: (input) => {
        calls.push(['migrateProject', input])
        return overrides.migrate ?? { ok: true, count: 2, backup: 'backup-v1', approved: false }
      },
    }),
  })
  return { api, calls }
}

test('确认、收尾验收、打回走同一个裁决入口，身份仍是用户', async () => {
  const { api, calls } = fakeState()

  const confirm = await gate(api, { body: { workspace: WORKSPACE, name: 'demo', gate: 'confirmPart' } })
  assert.equal(confirm.status, 200)
  assert.match(confirm.body.text, /P1/)

  const accept = await gate(api, { body: { workspace: WORKSPACE, name: 'demo', gate: 'acceptProject' } })
  assert.equal(accept.status, 200)
  assert.match(accept.body.text, /完成/)

  const decline = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'declinePart', reason: '不行' },
  })
  assert.equal(decline.status, 200)
  assert.match(decline.body.text, /P1/)

  assert.deepEqual(
    calls.map(([name]) => name),
    ['confirmPart', 'acceptProject', 'declinePart'],
  )
  assert.equal(calls[0][1].by, 'user')
  assert.equal(calls[2][1].reason, '不行')
})

test('逐张卡提交：确认也把 partId 原样交给状态机与通知，不带编号时照旧', async () => {
  const notified = []
  const { api, calls } = fakeState({
    notify: (payload) => notified.push(payload),
    confirm: { ok: true, part: { id: 'P2' } },
  })

  const confirmed = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'confirmPart', part: 'P2' },
  })
  assert.equal(confirmed.status, 200)
  assert.match(confirmed.body.text, /P2/)
  assert.deepEqual(calls.at(-1), [
    'confirmPart',
    { by: 'user', project: 'demo', reason: '', part: 'P2' },
  ])
  assert.equal(notified.length, 1)
  assert.equal(notified[0].action, 'confirmPart')
  assert.equal(notified[0].part, 'P2')

  // 单候选时浏览器不带 part：路由不替它凭空补一个空 part。
  const single = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'confirmPart' },
  })
  assert.equal(single.status, 200)
  assert.deepEqual(calls.at(-1), ['confirmPart', { by: 'user', project: 'demo', reason: '' }])
})

test('面板裁决成功之后把「用户刚做了什么」交出去；失败不交', async () => {
  const notified = []
  const { api } = fakeState({ notify: (payload) => notified.push(payload) })

  const declined = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'declinePart', part: 'P2', reason: '不行' },
  })
  assert.equal(declined.status, 200)

  assert.equal(notified.length, 1, '一次裁决只通知一次')
  assert.equal(notified[0].workspace, WORKSPACE)
  assert.equal(notified[0].project, 'demo')
  assert.equal(notified[0].action, 'declinePart')
  assert.equal(notified[0].part, 'P2')
  assert.equal(notified[0].reason, '不行')

  // 裁决失败时不通知模型：失败只回面板。
  const failing = fakeState({
    notify: (payload) => notified.push(payload),
    reject: { ok: false, problem: '驳回必须写理由' },
  })
  await gate(failing.api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'rejectPlan', reason: '' },
  })
  assert.equal(notified.length, 1, '失败的裁决不该通知')
})

test('路由只转发裁决给出的动作名：解除阻塞可指名部分，未知动作一律拒', async () => {
  // 「先部分、后收尾」那条回退不再在这里 —— 它住在 lib/decision.js 里，
  // 由裁决的 actions 给出（见 test/decision.test.js）。路由只转发。
  const { api, calls } = fakeState()

  const resolved = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'resolvePart', part: 'P2', reason: '修好了' },
  })
  assert.equal(resolved.status, 200)
  assert.deepEqual(calls.at(-1), [
    'resolvePart',
    { by: 'user', project: 'demo', reason: '修好了', part: 'P2' },
  ])

  const unknown = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'decline' },
  })
  assert.equal(unknown.status, 400)
  assert.match(unknown.body.problem, /decline/)
})

test('桌面端没有 Origin（file:// 承载）时放行，因为跨站页面不会省略它', async () => {
  const { api, calls } = fakeState()
  const { status, body } = await gate(api, {
    origin: null,
    body: { workspace: WORKSPACE, name: 'demo', gate: 'approvePlan' },
  })
  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.deepEqual(calls, [['approvePlan', { by: 'user', project: 'demo', reason: '' }]])
})

test('Origin 为 null 同样放行 —— 桌面端 fetch 实际带的就是 null', async () => {
  const { api } = fakeState()
  const { status } = await gate(api, {
    origin: 'null',
    body: { workspace: WORKSPACE, name: 'demo', gate: 'approvePlan' },
  })
  assert.equal(status, 200)
})

test('Origin 与 Host 不一致时被拒，跨源页面发不进来', async () => {
  const { api, calls } = fakeState()
  const { status } = await gate(api, {
    origin: 'http://evil.example',
    host: '127.0.0.1:56695',
    body: { workspace: WORKSPACE, name: 'demo', gate: 'approvePlan' },
  })
  assert.equal(status, 403)
  assert.deepEqual(calls, [])
})

test('同源批准计划：身份固定为用户，项目名原样交给状态机', async () => {
  const { api, calls } = fakeState()
  const { status, body } = await gate(api, {
    body: { workspace: WORKSPACE, name: '面板演示', gate: 'approvePlan' },
  })

  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.deepEqual(calls, [['approvePlan', { by: 'user', project: '面板演示', reason: '' }]])
})

test('同源打回：理由原样交给状态机，状态机的拒绝原文透传回来', async () => {
  const { api, calls } = fakeState({ reject: { ok: false, problem: '驳回必须写理由' } })
  const { status, body } = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'rejectPlan', reason: '   ' },
  })

  assert.equal(status, 200)
  assert.equal(body.ok, false)
  assert.equal(body.problem, '驳回必须写理由')
  assert.deepEqual(calls, [['rejectPlan', { by: 'user', project: 'demo', reason: '' }]])
})

test('不认识的裁决与没有接上状态机时都说清楚，而不是假装成功', async () => {
  const { api } = fakeState()
  const unknown = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'abandon' },
  })
  assert.equal(unknown.status, 400)
  assert.match(unknown.body.problem, /abandon/)

  const noState = createPanelApi()
  const missing = await gate(noState, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'approvePlan' },
  })
  assert.equal(missing.status, 500)
})

test('POST 到别的路径是 404，不是静默成功', async () => {
  const { api } = fakeState()
  const { status } = await gate(api, {
    path: `${PANEL_PREFIX}/projects`,
    body: { workspace: WORKSPACE, name: 'demo', gate: 'approvePlan' },
  })
  assert.equal(status, 404)
})

// ── 详情页「更多操作」：五个维护动作 ─────────────────────────

test('五个维护动作走同一条裁决入口：理由与 AC 勾选原样交给状态机', async () => {
  const { api, calls } = fakeState()

  const abandon = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'abandonProject', reason: '不做了' },
  })
  assert.equal(abandon.status, 200)
  assert.equal(abandon.body.ok, true)
  assert.match(abandon.body.text, /放弃/)

  const criteria = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'reopenCriteria' },
  })
  assert.equal(criteria.status, 200)
  assert.match(criteria.body.text, /2 条/)

  const contract = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'reopenContract' },
  })
  assert.equal(contract.status, 200)
  assert.match(contract.body.text, /1 个/)

  const approve = await gate(api, {
    body: {
      workspace: WORKSPACE,
      name: 'demo',
      gate: 'approveCriteria',
      ids: ['AC-1', ' AC-2 ', ''],
    },
  })
  assert.equal(approve.status, 200)
  assert.match(approve.body.text, /AC-1/)

  const migrate = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'migrateProject' },
  })
  assert.equal(migrate.status, 200)
  assert.match(migrate.body.text, /备份/)

  assert.deepEqual(
    calls.map(([name]) => name),
    ['abandonProject', 'reopenCriteria', 'reopenContract', 'approveCriteria', 'migrateProject'],
  )
  // 回执直接显示在面板上：和按钮一样用大白话，不堆行话（ADR-0009 第 6 条）。
  for (const text of [abandon.body.text, criteria.body.text, contract.body.text, approve.body.text, migrate.body.text]) {
    assert.doesNotMatch(text, /契约|指纹|验收标准|迁移|覆盖|派分|判断型/)
  }
  assert.equal(calls[0][1].by, 'user')
  assert.equal(calls[0][1].reason, '不做了')
  // 别的动作没有「勾选」这回事，就不往状态机塞一个空数组。
  assert.ok(!('ids' in calls[1][1]))
  // 勾选原样透传：只去空白，不替用户改名单。
  assert.deepEqual(calls[3][1].ids, ['AC-1', 'AC-2'])
})

test('维护动作失败时把宿主原文交回去，不假装成功', async () => {
  const { api } = fakeState({ abandon: { ok: false, problem: '放弃项目必须写理由' } })

  const { status, body } = await gate(api, {
    body: { workspace: WORKSPACE, name: 'demo', gate: 'abandonProject', reason: '  ' },
  })

  assert.equal(status, 200)
  assert.equal(body.ok, false)
  assert.equal(body.problem, '放弃项目必须写理由')
})

test('维护动作同样只接受同源请求', async () => {
  const { api, calls } = fakeState()

  const { status } = await gate(api, {
    origin: 'http://evil.example',
    host: '127.0.0.1:56695',
    body: { workspace: WORKSPACE, name: 'demo', gate: 'migrateProject' },
  })

  assert.equal(status, 403)
  assert.deepEqual(calls, [])
})

test('单独批准的回执摊开这次收下的新声明', async () => {
  const { api } = fakeState({
    approveCriteria: {
      ok: true,
      ids: ['AC-1', 'AC-2'],
      approved: [
        {
          id: 'AC-1',
          text: '能登录',
          check: {
            kind: 'command',
            command: 'node test',
            expectExit: 0,
            allowEmptyOutput: true,
            proves: 'node test 退出码为 0',
            notProves: '没验证界面交互',
          },
        },
        {
          id: 'AC-2',
          text: '界面顺眼',
          check: { kind: 'judgement', lookFor: '打开面板亲眼看排版' },
        },
      ],
    },
  })

  const result = await gate(api, {
    body: {
      workspace: WORKSPACE,
      name: 'demo',
      gate: 'approveCriteria',
      ids: ['AC-1', 'AC-2'],
    },
  })

  assert.equal(result.status, 200)
  assert.match(result.body.text, /已批准这几条的核对方法：AC-1、AC-2/)
  assert.match(result.body.text, /证明了什么：node test 退出码为 0/)
  assert.match(result.body.text, /没证明什么：没验证界面交互/)
  assert.match(result.body.text, /请你看什么：打开面板亲眼看排版/)
  assert.match(result.body.text, /只批准了这几条/)
})

// ── 自检（doctor）只读路由 ──────────────────────────────

test('自检路由把装配好的报告回给面板，参数只收工作区绝对路径', async () => {
  const seen = []
  const api = createDoctorApi({
    report: (workspace) => {
      seen.push(workspace)
      return 'manager 自检\n\nDSH 版本：0.3.0'
    },
  })

  const { status, body } = await call(
    api,
    `${PANEL_PREFIX}/doctor?workspace=${encodeURIComponent(WORKSPACE)}`,
  )
  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.match(body.text, /DSH 版本/)
  assert.deepEqual(seen, [WORKSPACE])

  const missing = await call(api, `${PANEL_PREFIX}/doctor`)
  assert.equal(missing.status, 400)
  assert.match(missing.body.problem, /workspace/)

  const relative = await call(api, `${PANEL_PREFIX}/doctor?workspace=.%2Fsomewhere`)
  assert.equal(relative.status, 400)
  assert.match(relative.body.problem, /绝对路径/)

  const posted = await call(api, `${PANEL_PREFIX}/doctor`, { method: 'POST' })
  assert.equal(posted.status, 405)
})

test('自检跑不起来时交回原文；宿主没接上装配时明说，不假装成功', async () => {
  const broken = createDoctorApi({
    report: () => {
      throw new Error('读不到技能目录')
    },
  })
  const { status, body } = await call(
    broken,
    `${PANEL_PREFIX}/doctor?workspace=${encodeURIComponent(WORKSPACE)}`,
  )
  assert.equal(status, 200)
  assert.equal(body.ok, false)
  assert.match(body.problem, /读不到技能目录/)

  const unwired = createDoctorApi()
  const missing = await call(
    unwired,
    `${PANEL_PREFIX}/doctor?workspace=${encodeURIComponent(WORKSPACE)}`,
  )
  assert.equal(missing.status, 500)
  assert.match(missing.body.problem, /自检装配/)
})

test('宿主侧注册：自检路由是匿名的只读路由，不需要会话武装', async () => {
  const registered = []
  const webServer = {
    register: (route) => {
      registered.push(route)
      return () => {}
    },
  }
  const ctx = {
    get: (key) => (key === 'webServer' ? webServer : undefined),
    effect: (fn) => fn(),
  }

  registerPanelRoutes(ctx, () => ({}), { doctorReport: (workspace) => `报告：${workspace}` })

  assert.deepEqual(
    registered.map((route) => route.path),
    [
      `${PANEL_PREFIX}/projects`,
      `${PANEL_PREFIX}/project`,
      `${PANEL_PREFIX}/awaiting`,
      `${PANEL_PREFIX}/diag`,
      `${PANEL_PREFIX}/doctor`,
      `${PANEL_PREFIX}/gate`,
    ],
  )

  const doctorRoute = registered.filter((route) => route.path === `${PANEL_PREFIX}/doctor`)[0]
  assert.equal(doctorRoute.auth, 'anonymous')
  // 直接按浏览器的方式调一次：这条路径里没有任何会话武装的检查。
  const response = await doctorRoute.resource(
    new Request(`http://local${PANEL_PREFIX}/doctor?workspace=${encodeURIComponent(WORKSPACE)}`),
  )
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.text, `报告：${WORKSPACE}`)
})

test('面板自检装配：显式工作区进去、报告正文出来，且不带会话武装那一行', async () => {
  const { dir, cleanup } = temp()
  try {
    const ctx = {
      get: (key) => (key === 'skills' ? { list: async () => [] } : undefined),
    }

    const text = await doctorReportForWorkspace(ctx, dir, {
      snapshotMode: 'files',
      evidenceTypes: ['test'],
    })

    assert.match(text, /manager 自检/)
    assert.ok(text.includes(`工作区：${dir}`), '报告里要写清读的是哪个工作区')
    assert.match(text, /snapshot=files/)
    assert.match(text, /evidenceTypes=test/)
    // 面板不是会话：报告里不该出现 /manager doctor 才有的那一行。
    assert.doesNotMatch(text, /会话武装/)
  } finally {
    cleanup()
  }
})

/** 裁决的 HTTP 壳：resource 路由只服务 GET/HEAD，写必须自己拥有请求生命周期。 */
function fakeExchange({ method = 'POST', headers = {}, body = '{}', url = `${PANEL_PREFIX}/gate` }) {
  const res = { statusCode: 0, headers: {}, body: '' }
  res.setHeader = (key, value) => {
    res.headers[key.toLowerCase()] = value
  }
  res.end = (text) => {
    res.body = String(text ?? '')
  }
  const req = {
    method,
    url,
    headers,
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(body)
    },
  }
  return { req, res }
}

test('handler 壳把 POST 正文转给裁决：同源批准成功并回 JSON', async () => {
  const { api, calls } = fakeState()
  const handle = createGateHandler(api)
  const { req, res } = fakeExchange({
    headers: { host: '127.0.0.1:56695', origin: 'http://127.0.0.1:56695', 'content-type': 'application/json' },
    body: JSON.stringify({ workspace: WORKSPACE, name: 'demo', gate: 'approvePlan' }),
  })

  await handle(req, res)

  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.body), { ok: true, text: '计划已批准' })
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')
  assert.deepEqual(calls, [['approvePlan', { by: 'user', project: 'demo', reason: '' }]])
})

test('handler 壳：GET 回 405，跨源写回 403，正文非 JSON 回 400', async () => {
  const { api } = fakeState()
  const handle = createGateHandler(api)

  const asGet = fakeExchange({ method: 'GET', headers: { host: 'h', origin: 'http://h' } })
  await handle(asGet.req, asGet.res)
  assert.equal(asGet.res.statusCode, 405)
  assert.equal(asGet.res.headers.allow, 'POST')

  const crossOrigin = fakeExchange({
    headers: { host: '127.0.0.1:56695', origin: 'http://evil.example' },
    body: JSON.stringify({ workspace: WORKSPACE, name: 'demo', gate: 'approvePlan' }),
  })
  await handle(crossOrigin.req, crossOrigin.res)
  assert.equal(crossOrigin.res.statusCode, 403)

  const broken = fakeExchange({
    headers: { host: '127.0.0.1:56695', origin: 'http://127.0.0.1:56695' },
    body: 'not json',
  })
  await handle(broken.req, broken.res)
  assert.equal(broken.res.statusCode, 400)
})

/**
 * 面板裁决后的唤醒：宿主侧按工作区找活跃会话发一行通知；
 * 找不到会话就记「待通知」，裁决本身照常成功。
 */
function projectWithPlan(dir, name = 'demo') {
  const state = createProjectState({
    store: createFsStore(join(dir, '.scratch')),
    runCommand: () => ({ code: 0, output: 'ok' }),
  })
  const started = state.startProject({ name, goal: '做点事', acceptance: judged(['能看见']) })
  assert.equal(started.ok, true, started.problem)
  const planned = state.submitPlan({
    parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }],
  })
  assert.equal(planned.ok, true, planned.problem)
  return started.slug
}

/** 装一份宿主半的面板路由：ctx 的 get 按名字给服务，形状与真实装配一致。 */
function hostPanel({ services = {} } = {}) {
  const registered = new Map()
  const webServer = {
    register: (route) => {
      registered.set(route.path, route)
      return () => {}
    },
  }
  const ctx = {
    get: (key) => (key === 'webServer' ? webServer : services[key]),
    effect: (fn) => fn(),
  }
  registerPanelRoutes(
    ctx,
    (workspace) =>
      createProjectState({
        store: createFsStore(join(workspace, '.scratch')),
        runCommand: () => ({ code: 0, output: 'ok' }),
      }),
    { doctorReport: (workspace) => `报告：${workspace}` },
  )
  return registered
}

async function gateOverHttp(routes, body) {
  const exchange = fakeExchange({
    headers: {
      host: '127.0.0.1:56695',
      origin: 'http://127.0.0.1:56695',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  await routes.get(`${PANEL_PREFIX}/gate`).handler(exchange.req, exchange.res)
  return { status: exchange.res.statusCode, body: JSON.parse(exchange.res.body) }
}

test('面板点下的裁决也唤醒主对话：按工作区找到活跃会话就发一行带指令的通知', async () => {
  const { dir, cleanup } = temp()
  try {
    const slug = projectWithPlan(dir)
    const nudged = []
    const seenFilters = []
    const routes = hostPanel({
      services: {
        sessionQuery: {
          filterSessions: async (filters) => {
            seenFilters.push(filters)
            return [
              { header: { id: 'child-session', cwd: dir, origin: 'subagent' } },
              { header: { id: 'main-session', cwd: dir } },
            ]
          },
        },
        sessionController: {
          prompt: async (request) => {
            nudged.push(request)
          },
        },
      },
    })

    const response = await gateOverHttp(routes, {
      workspace: dir,
      name: slug,
      gate: 'approvePlan',
    })

    assert.equal(response.status, 200)
    assert.equal(response.body.ok, true)
    // 只查这个工作区里活着的会话，而且是主对话，不是子对话。
    assert.deepEqual(seenFilters[0], [
      { kind: 'cwd', values: [dir] },
      { kind: 'availability', values: ['live'] },
    ])
    assert.equal(nudged.length, 1, '面板裁决也要且只发一次通知')
    assert.equal(nudged[0].sessionId, 'main-session')
    const text = nudged[0].content.map((item) => item.text).join('\n')
    assert.match(text, /用户刚在面板里批准了计划/)
    assert.match(text, new RegExp(`（项目 ${slug}）`))
    assert.match(text, /请接着派分/)
  } finally {
    cleanup()
  }
})

test('面板找不到活跃会话时记「待通知」，裁决照常成功', async () => {
  const { dir, cleanup } = temp()
  try {
    const slug = projectWithPlan(dir)
    const routes = hostPanel() // 没有 sessionQuery / sessionController：找不到会话

    const response = await gateOverHttp(routes, {
      workspace: dir,
      name: slug,
      gate: 'approvePlan',
    })

    assert.equal(response.status, 200)
    assert.equal(response.body.ok, true, '通知发不出去不能影响裁决本身')
    const noticeFile = join(dir, '.scratch', slug, '.notice')
    assert.ok(existsSync(noticeFile), '找不到会话时要记一笔待通知')
    assert.match(readFileSync(noticeFile, 'utf8'), /用户刚在面板里批准了计划/)
  } finally {
    cleanup()
  }
})

test('/awaiting 在 DSH 0.4 上从默认环境取工作区目录：Workspace 没有 path 也能列出', async () => {
  const { dir, cleanup } = temp()
  try {
    projectWithPlan(dir)
    const lookedUp = []
    // 0.4 的 Workspace 字段可能是原型 getter：展开会丢标题，必须显式读。
    const modern = { id: 'ws-1', defaultEnvironmentId: 'env-1', sessionIds: [] }
    Object.defineProperty(modern, 'title', { enumerable: false, get: () => '演示工作区' })
    const routes = hostPanel({
      services: {
        workspaceRegistry: {
          list: () => [
            modern,
            { path: dir, title: '旧版工作区' },
            { id: 'ws-2', title: '没有环境', defaultEnvironmentId: '', sessionIds: [] },
          ],
          environments: {
            mainDirectory: (id) => {
              lookedUp.push(id)
              if (id === 'env-1') return dir
              throw new Error('没有这个环境')
            },
          },
        },
      },
    })

    const response = await routes.get(`${PANEL_PREFIX}/awaiting`).resource(
      new Request(`http://local${PANEL_PREFIX}/awaiting`),
    )
    const body = await response.json()

    assert.equal(response.status, 200)
    assert.deepEqual(body.workspaces, [
      { path: dir, title: '演示工作区', waiting: true },
      { path: dir, title: '旧版工作区', waiting: true },
    ])
    assert.deepEqual(lookedUp, ['env-1'], '旧版 path 不再去查环境；没有环境 id 的条目跳过')
  } finally {
    cleanup()
  }
})

/** 面板路由的延迟注册：webServer 可能在 apply 之后才就绪。 */
const ROUTES = [
  { kind: 'exact', path: `${PANEL_PREFIX}/projects` },
  { kind: 'exact', path: `${PANEL_PREFIX}/project` },
  { kind: 'exact', path: `${PANEL_PREFIX}/gate` },
]

test('冷启动：webServer 还没就绪时先等，就绪后再注册三条路由', () => {
  const registered = []
  let pending = null
  const ctx = {
    effect: () => {},
    get: () => undefined,
    inject: (deps, callback) => {
      assert.deepEqual(deps, ['webServer'])
      pending = callback
    },
  }

  const outcome = registerPanelRoutesOn(ctx, ROUTES)

  assert.equal(outcome, 'deferred')
  assert.deepEqual(registered, []) // 服务没就绪，一条都没注册

  const webServer = {
    register: (route) => {
      registered.push(route.path)
      return () => {}
    },
  }
  pending({ webServer, effect: (factory) => { factory() } })

  assert.deepEqual(registered, [ROUTES[0].path, ROUTES[1].path, ROUTES[2].path])
})

test('没有 inject 的旧上下文：有 webServer 就立刻注册，没有就安静跳过', () => {
  const registered = []
  const webServer = {
    register: (route) => {
      registered.push(route.path)
      return () => {}
    },
  }

  assert.equal(
    registerPanelRoutesOn({ effect: (factory) => { factory() }, get: () => webServer }, ROUTES),
    'immediate',
  )
  assert.equal(registered.length, 3)

  assert.equal(registerPanelRoutesOn({ effect: (factory) => { factory() }, get: () => undefined }, ROUTES), 'skipped')
  assert.equal(registered.length, 3)
})

test('webServer 在但 register 不像函数时也不炸', () => {
  assert.equal(registerPanelRoutesOn({ effect: () => {}, get: () => ({}) }, ROUTES), 'skipped')
})

test('整体核对改过：面板读到待批准计划与新声明；同源 approvePlan 重批且不重置 AC 批准', async () => {
  const { dir, cleanup } = temp()
  try {
    const store = createFsStore(join(dir, '.scratch'))
    const state = createProjectState({
      store,
      now: () => Date.parse('2026-11-23T00:00:00.000Z'),
      runCommand: () => ({ code: 0, output: 'ok' }),
      runVerify: () => ({ ok: true, code: 0, output: 'ok' }),
    })
    assert.equal(
      state.startProject({
        name: 'demo',
        goal: '做点事',
        acceptance: checked(['能看见']),
        verify: overallCheck('node test/run.js'),
      }).ok,
      true,
    )
    assert.equal(
      state.submitPlan({
        parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }],
      }).ok,
      true,
    )
    assert.equal(state.approvePlan({ by: 'user' }).ok, true)
    const before = state.status('demo').project

    // 只改整体核对的「证明了什么」：指纹对不上，当前计划批准失效。
    const projectFile = join(dir, '.scratch', 'demo', 'project.md')
    writeFileSync(
      projectFile,
      readFileSync(projectFile, 'utf8').replace(
        '证明了什么：命令 node test/run.js 跑过且退出码为 0',
        '证明了什么：命令 node test/run.js 跑过，退出码 0 且输出里有 pass',
      ),
      'utf8',
    )

    // GET 详情：回到待批准计划，重批界面能看到新的整体核对与声明。
    const api = createPanelApi()
    const detailUrl = `${PANEL_PREFIX}/project?workspace=${encodeURIComponent(dir)}&name=demo`
    const { status, body } = await call(api, detailUrl)
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.equal(body.project.phase, 'awaiting-approval')
    assert.equal(body.project.phaseLabel, '待批准')
    assert.equal(body.project.approved, false)
    assert.equal(body.project.verifyPending, true)
    assert.equal(body.decision.kind, 'approve-plan')
    assert.equal(body.decision.verifyPending, true)
    assert.equal(body.overallCheck.command, 'node test/run.js')
    assert.equal(body.overallCheck.claims[0].text, '命令 node test/run.js 跑过，退出码 0 且输出里有 pass')
    assert.equal(body.decision.overallCheck.claims[0].text, body.overallCheck.claims[0].text)
    assert.equal(body.decision.overallCheck.claims[1].text, '没有覆盖这条整体核对之外的其它行为')

    // 同源 POST：失效期间单条批准被拒（整体核对只走计划批准契约）。
    const routes = hostPanel()
    const refused = await gateOverHttp(routes, {
      workspace: dir,
      name: 'demo',
      gate: 'approveCriteria',
      ids: ['AC-1'],
    })
    assert.equal(refused.status, 200)
    assert.equal(refused.body.ok, false)
    assert.match(refused.body.problem, /整体核对/)
    assert.match(refused.body.problem, /重新批准/)

    // 同一个面板批准动作：不重交计划，直接重批整体核对。
    const approvedAgain = await gateOverHttp(routes, {
      workspace: dir,
      name: 'demo',
      gate: 'approvePlan',
    })
    assert.equal(approvedAgain.status, 200)
    assert.equal(approvedAgain.body.ok, true, approvedAgain.body.problem)

    const after = state.status('demo').project
    assert.equal(after.phase, 'executing')
    assert.equal(after.approved, true)
    assert.equal(after.verifyPending, false)
    assert.deepEqual(after.checkApprovals, before.checkApprovals, 'AC 检查的批准与时间保持不动')
    assert.equal(after.acceptanceHash, before.acceptanceHash)
    assert.equal(after.approvals.filter((record) => record.kind === 'approved').length, 2)

    const reread = await call(api, detailUrl)
    assert.equal(reread.body.project.phase, 'executing')
    assert.equal(reread.body.project.verifyPending, false)
    assert.equal(reread.body.decision.kind, null)
  } finally {
    cleanup()
  }
})

test('详情把最近检查与收尾材料（含当时声明快照）交给面板', async () => {
  const { dir, cleanup } = temp()
  try {
    const state = createProjectState({
      store: createFsStore(join(dir, '.scratch')),
      runCommand: () => ({ code: 0, output: 'ok' }),
      runChild: async () => ({
        ok: true,
        report: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
      }),
      runVerify: () => ({ ok: true, code: 0, output: 'ok' }),
    })
    assert.equal(
      state.startProject({
        name: 'demo',
        goal: '做点事',
        acceptance: checked(['能登录']),
        verify: overallCheck('check'),
      }).ok,
      true,
    )
    state.submitPlan({
      parts: [{ title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] }],
    })
    state.approvePlan({ by: 'user' })
    await state.dispatchNext()
    assert.equal(state.verifyPart({ part: 'P1' }).ok, true)
    assert.equal(state.acceptRun({ summary: '逐条跑过', evidence: ['test：全绿'] }).ok, true)

    const api = createPanelApi()
    const detail = await call(
      api,
      `${PANEL_PREFIX}/project?workspace=${encodeURIComponent(dir)}&name=demo`,
    )

    assert.equal(detail.status, 200)
    assert.equal(detail.body.ok, true, detail.body.problem)
    const latest = detail.body.parts[0].latestCheck.checks[0]
    assert.equal(latest.stateLabel, '通过')
    assert.equal(latest.claims[0].text, '命令 check 的退出码是 0（本次假执行器固定通过）')
    assert.equal(latest.claims[1].text, '没有覆盖命令 check 之外的其它行为')
    assert.match(latest.detail, /命令 check → 退出码 0/)

    assert.equal(detail.body.decision.kind, 'confirm-acceptance')
    assert.equal(
      detail.body.decision.checks[0].claims[0].text,
      '命令 check 的退出码是 0（本次假执行器固定通过）',
    )
    assert.equal(detail.body.decision.overall.id, '整体核对')
    assert.equal(detail.body.decision.overall.command, 'check')
    assert.equal(detail.body.decision.overall.claims[0].text, '命令 check 跑过且退出码为 0')

    // 收尾进度与确认卡带同一份材料。
    assert.deepEqual(detail.body.acceptanceStage.checks, detail.body.decision.checks)
    assert.deepEqual(detail.body.acceptanceStage.overall, detail.body.decision.overall)
  } finally {
    cleanup()
  }
})
