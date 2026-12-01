import { test } from 'node:test'
import assert from 'node:assert/strict'

/**
 * 浏览器半的第一批测试。
 *
 * client.js 不是 ESM 模块：它是 `window.__ModuleLoader__.load({ factory })` 形态、
 * 由 DSH 的模块加载器在浏览器里执行。所以这里先摆一个假的 window 与一个假 React，
 * 再把里头那几条**纯判定**取出来直接喂数据 —— 不碰 DOM、不碰网络。
 *
 * 只有测试会先摆好 `__PROJECT_PANEL_HOOKS__`；生产里那个全局不存在，钩子等于没有。
 */
const captured = { definition: null }

globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      captured.definition = definition
    },
  },
}
globalThis.document = { addEventListener() {}, removeEventListener() {} }
globalThis.__PROJECT_PANEL_HOOKS__ = {}

await import('../client.js')

// 假 React：这里只跑工厂函数，不渲染任何组件（组件只在浏览器里被调用）。
const react = {
  createElement() {
    return null
  },
  useState(initial) {
    return [initial, function () {}]
  },
  useEffect() {},
  useRef(value) {
    return { current: value }
  },
  useCallback(fn) {
    return fn
  },
}

captured.definition.factory(function require(name) {
  if (name === 'react') return react
  throw new Error(`测试没有提供模块：${name}`)
})

const plugin = captured.definition.factory(function require(name) {
  if (name === 'react') return react
  throw new Error(`测试没有提供模块：${name}`)
})

const pure = globalThis.__PROJECT_PANEL_HOOKS__.pure

test('浏览器半能取到纯判定（钩子装上了）', () => {
  assert.ok(pure, 'client.js 应该把纯判定挂到测试钩子上')
  assert.equal(typeof pure.gateSpec, 'function')
  assert.ok(captured.definition, '模块还是照常注册给别人用')
  assert.deepEqual(plugin.inject, ['slots', 'locale'])
  assert.equal(typeof plugin.apply, 'function')
})

// ── 详情属于谁 ────────────────────────────────────────────

test('切项目之后，上一个项目的详情不算「本项目的」', () => {
  const payload = { ok: true, project: { slug: '甲' } }

  assert.equal(pure.detailBelongsTo(payload, '甲'), true)
  assert.equal(pure.detailBelongsTo(payload, '乙'), false)
  assert.equal(pure.detailBelongsTo(payload, null), false)
  assert.equal(pure.detailBelongsTo(null, '甲'), false)
  assert.equal(pure.detailBelongsTo({ ok: false, problem: '读不出来' }, '甲'), false)
})

// ── 提示点 ────────────────────────────────────────────────

// ── 裁决的身份 ────────────────────────────────────────────

test('同一份裁决身份相同；换一份（哪怕同类）身份就变', () => {
  const one = { kind: 'confirm-part', partId: 'P1' }
  assert.equal(pure.decisionKey(one), pure.decisionKey({ ...one }))
  assert.notEqual(pure.decisionKey(one), pure.decisionKey({ ...one, partId: 'P2' }))
  assert.notEqual(pure.decisionKey(one), pure.decisionKey({ ...one, kind: 'unblock' }))
  assert.notEqual(
    pure.decisionKey({ kind: 'unblock', candidates: [{ partId: 'P1' }] }),
    pure.decisionKey({ kind: 'unblock', candidates: [{ partId: 'P1' }, { partId: 'P2' }] }),
  )
  assert.equal(pure.decisionKey(null), '')
})

// ── 全局提示点：扫描哪些工作区、怎么算「有东西在等」────────

test('一个工作区里有没有在等的项目：按行上的 waiting 判断', () => {
  assert.equal(pure.hasWaiting({ projects: [{ ok: true, waiting: true }] }), true)
  assert.equal(pure.hasWaiting({ projects: [{ ok: true, waiting: false }] }), false)
  assert.equal(
    pure.hasWaiting({ projects: [{ ok: false, waiting: true }] }),
    false,
    '读不出来的行不该点亮提示点',
  )
  assert.equal(pure.hasWaiting({ projects: [] }), false)
  assert.equal(pure.hasWaiting(null), false)
})

test('扫描哪些工作区：按路径去重、去掉空的', () => {
  assert.deepEqual(
    pure.scanPlan([{ path: 'A' }, { path: 'B' }, { path: 'A' }, { path: '' }, {}, null]),
    ['A', 'B'],
  )
  assert.deepEqual(pure.scanPlan(null), [])
})

test('任何一个工作区在等，侧栏就该亮', () => {
  assert.equal(pure.anyWaiting({}), false)
  assert.equal(pure.anyWaiting({ A: false, B: false }), false)
  assert.equal(pure.anyWaiting({ A: false, B: true }), true)
})

test('宿主回的「哪些工作区在等」按路径摊平；形状不对就返回 null', () => {
  assert.deepEqual(
    pure.awaitingByPath({
      ok: true,
      workspaces: [{ path: 'A', waiting: true }, { path: 'B', waiting: false }, { path: '' }],
    }),
    { A: true, B: false },
  )
  assert.equal(pure.awaitingByPath({ ok: false }), null)
  assert.equal(pure.awaitingByPath({ ok: true, workspaces: 'nope' }), null)
  assert.equal(pure.awaitingByPath({ ok: true, workspaces: [], unsupported: true }), null)
  assert.equal(pure.awaitingByPath(null), null)
})

test('列表上写清「等的是哪一种裁决」：一个点看不出区别', () => {
  assert.equal(pure.waitingLabel('approve-plan'), '待批准计划')
  assert.equal(pure.waitingLabel('unblock'), '待解除')
  assert.equal(pure.waitingLabel('confirm-part'), '待确认')
  assert.equal(pure.waitingLabel('confirm-acceptance'), '待收尾确认')
  assert.equal(pure.waitingLabel('以后新加的'), '待处理')
  assert.equal(pure.waitingLabel(null), '')
  assert.equal(pure.waitingLabel(undefined), '')
})

// ── 浏览器适配层要认得宿主真给的裁决形状 ──────────────────

test('宿主真算出来的裁决，喂给卡片适配层不炸、也不掉', async () => {
  const { openDecision } = await import('../lib/decision.js')

  const cases = [
    { project: { phase: 'awaiting-approval', approved: false }, kind: 'approve-plan' },
    {
      project: {
        phase: 'executing',
        approved: true,
        parts: [{ id: 'P1', title: '甲' }],
        records: [{ partId: 'P1', status: 'blocked', blockedReason: '缺 key' }],
      },
      kind: 'unblock',
    },
    {
      project: {
        phase: 'executing',
        approved: true,
        parts: [{ id: 'P1', title: '甲' }],
        records: [{ partId: 'P1', status: 'needs-user-verification', summary: '看眼' }],
      },
      kind: 'confirm-part',
    },
    {
      project: {
        phase: 'acceptance',
        approved: true,
        allPartsVerified: true,
        acceptancePending: true,
        acceptanceRun: [{ status: 'needs-user-verification', summary: '跑过了', evidence: [] }],
      },
      kind: 'confirm-acceptance',
    },
  ]

  for (const item of cases) {
    const decision = openDecision(item.project)
    assert.equal(decision.kind, item.kind, '宿主算出来的 kind 要对得上')
    const spec = pure.gateSpec({ decision: decision })
    assert.ok(spec, `${item.kind} 必须能画出一张卡`)
    assert.equal(spec.key, pure.decisionKey(decision))
    assert.equal(typeof spec.title, 'string')
  }
})

// ── 裁决卡片 ──────────────────────────────────────────────

test('计划待批准：卡片有同意与打回两个动作，身份能对上', () => {
  const detail = {
    decision: {
      kind: 'approve-plan',
      partsCount: 3,
      criteriaCount: 2,
      actions: { yes: { action: 'approvePlan' }, no: { action: 'rejectPlan', requiresReason: true } },
    },
  }

  const spec = pure.gateSpec(detail)

  assert.equal(spec.title, '等你批准计划')
  assert.match(spec.text, /3 个部分/)
  assert.match(spec.text, /2 条验收标准/)
  assert.deepEqual(spec.yes, { action: 'approvePlan' })
  assert.equal(spec.noLabel, '打回')
  assert.equal(spec.only, undefined)
  assert.equal(spec.key, pure.decisionKey(detail.decision))
})

test('判断型确认：标题带上是哪一部分，打回也带着它', () => {
  const detail = {
    decision: {
      kind: 'confirm-part',
      partId: 'P2',
      title: '做登录页',
      summary: '界面做完了',
      evidence: ['docs/a.png'],
      actions: {
        yes: { action: 'confirmPart', partId: 'P2' },
        no: { action: 'declinePart', partId: 'P2', requiresReason: true },
      },
    },
  }

  const spec = pure.gateSpec(detail)

  assert.equal(spec.title, '等你确认：P2「做登录页」')
  assert.equal(spec.text, '界面做完了')
  assert.deepEqual(spec.evidence, ['docs/a.png'])
  assert.deepEqual(spec.no, { action: 'declinePart', partId: 'P2', requiresReason: true })
})

test('解除卡住：没有打回动作，写说明是必填的；多个候选时逐行给', () => {
  const single = pure.gateSpec({
    decision: {
      kind: 'unblock',
      partId: 'P1',
      title: '做登录页',
      candidates: [{ partId: 'P1', title: '做登录页', status: 'blocked', need: '缺 key' }],
      actions: { yes: { action: 'resolvePart', partId: 'P1', requiresReason: true }, no: null },
    },
  })
  assert.equal(single.no, null, '解除没有打回')
  assert.equal(single.noLabel, null)
  assert.equal(single.yesRequiresReason, true)

  const many = pure.gateSpec({
    decision: {
      kind: 'unblock',
      candidates: [
        { partId: 'P1', title: '甲', status: 'blocked', need: '缺 key' },
        { partId: 'P2', title: '乙', status: 'interrupted', need: '' },
      ],
      actions: { yes: { action: 'resolvePart', requiresReason: true }, no: null },
    },
  })
  assert.equal(many.candidates.length, 2)
  assert.match(many.text, /一个/)
})

test('没有裁决，或状态自相矛盾时：不给按钮', () => {
  assert.equal(pure.gateSpec({ decision: { kind: null, alsoWaiting: 0 } }), null)
  assert.equal(pure.gateSpec({ decision: null }), null)

  const broken = pure.gateSpec({
    decision: { kind: null, problem: '记录里同时有多个部分在等确认（P1、P2）' },
  })
  assert.equal(broken.only, true)
  assert.match(broken.text, /多个部分在等确认/)
  assert.equal(broken.yes, undefined)
})

test('这一版不认识的裁决：也给一张看得见的卡，不静默消失', () => {
  const spec = pure.gateSpec({
    decision: { kind: '以后新加的', actions: { yes: { action: 'x' }, no: null } },
  })

  assert.ok(spec, '不认识的 kind 不能返回 null —— 那等于整张卡凭空消失')
  assert.match(spec.text, /不认识/)
  assert.match(spec.text, /以后新加的/)
})

test('没有裁决、或状态坏了但没给出问题：不给卡', () => {
  assert.equal(pure.gateSpec({ decision: null }), null)
  assert.equal(pure.gateSpec({ decision: { kind: null, problem: '' } }), null)
})
