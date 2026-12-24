import { test } from 'node:test'
import assert from 'node:assert/strict'

import { checkResultView, overallResultView } from '../lib/checks.js'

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
  // 注册面的用例会真的跑 apply（它会起「有没有东西在等」的全局扫描与 focus 监听），
  // 这里给同名空壳；扫描的定时器由测试在收尾时调 effect 的清理函数停掉。
  addEventListener() {},
  removeEventListener() {},
}
// 抽屉要 portal 到 body：给一个假 body 装 portal 的目标节点。
globalThis.document = { addEventListener() {}, removeEventListener() {}, body: {} }
globalThis.__PROJECT_PANEL_HOOKS__ = {}

await import('../client.js')

// 假 React：只跑工厂函数与组件函数，不渲染 DOM。createElement 造一棵能遍历的树，
// 好让「更多操作」区与「自检」抽屉的**初始渲染**也能被断言（交互仍只能由用户在界面上点）。
const react = {
  Fragment: 'fragment',
  createElement(type, props, ...children) {
    return { type, props: props || {}, children }
  },
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, function () {}]
  },
  useEffect() {},
  useRef(value) {
    return { current: value }
  },
  useCallback(fn) {
    return fn
  },
}

// 假 react-dom：只记下 portal 画到了哪个容器上，不碰 DOM。
const portalCalls = []
const fakeReactDom = {
  createPortal(node, container) {
    portalCalls.push(container)
    return { type: 'portal', props: { container }, children: [node] }
  },
}

function fakeRequire(name) {
  if (name === 'react') return react
  if (name === 'react-dom') return fakeReactDom
  throw new Error(`测试没有提供模块：${name}`)
}

captured.definition.factory(fakeRequire)

const plugin = captured.definition.factory(fakeRequire)

const pure = globalThis.__PROJECT_PANEL_HOOKS__.pure

/** 把一棵假 React 树摊成文本，供「画出来的是什么」的断言用。 */
function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  return textOf(node.children)
}

/** 按元素类型/属性挑出节点：组件树是普通对象，断言不需要真 DOM。 */
function findAll(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    node.forEach(function (child) {
      findAll(child, predicate, out)
    })
    return out
  }
  if (predicate(node)) out.push(node)
  findAll(node.children, predicate, out)
  return out
}

function noop() {}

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

  assert.equal(spec.title, '这份计划等你点头')
  assert.match(spec.text, /3 块/)
  assert.match(spec.text, /2 条「怎样算做完」/)
  assert.doesNotMatch(spec.text, /验收标准|覆盖|派分/)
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

  assert.equal(spec.title, '这块活等你确认：P2「做登录页」')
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

test('多块活同时等确认：一块一张卡，每张各自确认 / 打回，partId 跟着走', () => {
  const detail = {
    decision: {
      kind: 'confirm-part',
      candidates: [
        { partId: 'P1', title: '做登录页', summary: '看眼 P1', evidence: ['docs/1.png'] },
        { partId: 'P2', title: '写文档', summary: '看眼 P2', evidence: ['docs/2.png'] },
      ],
      actions: {
        yes: { action: 'confirmPart' },
        no: { action: 'declinePart', requiresReason: true },
      },
    },
  }

  const spec = pure.gateSpec(detail)
  assert.equal(spec.kind, 'confirm-part')
  assert.equal(spec.cards.length, 2)
  assert.deepEqual(
    spec.cards.map((card) => [card.partId, card.yes, card.no]),
    [
      [
        'P1',
        { action: 'confirmPart', partId: 'P1' },
        { action: 'declinePart', partId: 'P1', requiresReason: true },
      ],
      [
        'P2',
        { action: 'confirmPart', partId: 'P2' },
        { action: 'declinePart', partId: 'P2', requiresReason: true },
      ],
    ],
  )
  assert.match(spec.title, /2 块/)

  // 画出来：顶部一张 + 每块活一张，每张卡各自「确认完成」「打回」；
  // 点一下带的是那张卡的 partId，浏览器不替宿主挑一个。
  const submitted = []
  const gate = {
    mode: 'idle',
    reason: '',
    busy: false,
    result: null,
    setMode: noop,
    setReason: noop,
    submit: (action, key) => submitted.push([action, key]),
  }
  const tree = pure.renderGate(detail, gate)
  const cards = findAll(tree, (node) => node.props && node.props.className === 'pp-card pp-gate')
  assert.equal(cards.length, 3, '顶部一张 + 每块活一张')

  const buttons = findAll(tree, (node) => node.type === 'button')
  assert.deepEqual(
    buttons.map((node) => textOf(node)),
    ['确认完成', '打回', '确认完成', '打回'],
  )

  buttons[1].props.onClick()
  buttons[2].props.onClick()
  assert.deepEqual(submitted, [
    [{ action: 'declinePart', partId: 'P1', requiresReason: true }, spec.key],
    [{ action: 'confirmPart', partId: 'P2' }, spec.key],
  ])
})

test('没有裁决，或宿主只给了问题不给动作时：不给按钮', () => {
  assert.equal(pure.gateSpec({ decision: { kind: null, alsoWaiting: 0 } }), null)
  assert.equal(pure.gateSpec({ decision: null }), null)

  const broken = pure.gateSpec({
    decision: { kind: null, problem: '部分记录读不出来：第 3 行认不出来' },
  })
  assert.equal(broken.only, true)
  assert.match(broken.text, /读不出来/)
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

test('没有裁决、或宿主也没给出问题：不给卡', () => {
  assert.equal(pure.gateSpec({ decision: null }), null)
  assert.equal(pure.gateSpec({ decision: { kind: null, problem: '' } }), null)
})

// ── 详情页「更多操作」：五个维护动作 ──────────────────────

test('五个维护动作的动作名与状态机同名，按钮名与确认提示都用大白话', () => {
  const actions = pure.moreActions()

  assert.deepEqual(
    actions.map((action) => action.action),
    ['abandonProject', 'reopenCriteria', 'reopenContract', 'approveCriteria', 'migrateProject'],
  )
  assert.deepEqual(
    actions.map((action) => action.label),
    ['放弃这个项目', '重读「怎样算做完」', '重新登记「不许改的文件」', '只批准某条的核对方法', '把老项目升级成新版'],
  )
  // 命令名不进按钮正文，放在悬停提示里：会用命令的人找得到，不用的人不受干扰。
  assert.deepEqual(
    actions.map((action) => action.command),
    ['abandon', 'criteria', 'contract', 'approve-criteria', 'migrate'],
  )

  // 按钮名与确认提示里不堆行话 —— 这正是用户打回时提的那条要求。
  const jargon = /契约|指纹|验收标准|迁移|覆盖|派分|判断型/
  for (const action of actions) {
    assert.doesNotMatch(action.label, jargon, action.action + ' 的按钮名')
    assert.doesNotMatch(action.confirm, jargon, action.action + ' 的确认提示')
    assert.doesNotMatch(action.confirmLabel, jargon, action.action + ' 的确认按钮')
  }

  // 放弃是危险动作：必填理由，还讲清文件不会删。意思靠日常话表达，不用「存档」这种词。
  assert.equal(actions[0].danger, true)
  assert.equal(actions[0].requiresReason, true)
  assert.match(actions[0].confirm, /不会删/)
  assert.match(actions[0].confirm, /不会删/)
  assert.match(actions[0].reasonPlaceholder, /必填/)

  // 单条批准要勾 AC 编号；升级讲清先备份。
  assert.equal(actions[3].needsIds, true)
  assert.match(actions[4].confirm, /backup-v1/)

  for (const action of actions) {
    assert.equal(typeof action.confirm, 'string')
    assert.ok(action.confirm.length > 0, action.action)
    assert.equal(typeof action.confirmLabel, 'string')
  }

  // 每次返回新对象：调用方改它不会污染下一份视图。
  actions[0].label = '被改过'
  assert.equal(pure.moreActions()[0].label, '放弃这个项目')
})

test('待批准的检查编号只从宿主给的数据里取', () => {
  assert.deepEqual(
    pure.pendingCriteriaIds({
      criteria: [
        { id: 'AC-1', text: '能登录', pendingApproval: false },
        { id: 'AC-2', text: '能退出', pendingApproval: true },
      ],
    }),
    ['AC-2'],
  )
  assert.deepEqual(pure.pendingCriteriaIds({ criteria: [] }), [])
  assert.deepEqual(pure.pendingCriteriaIds(null), [])
})

test('更多操作区画出五个维护动作的入口，悬停提示里带对应命令', () => {
  const detail = {
    criteria: [{ id: 'AC-2', text: '能退出', pendingApproval: true }],
  }

  const tree = pure.DetailExtras({ detail, submit: noop, busy: false, result: null })
  const text = textOf(tree)

  assert.match(text, /更多操作/)
  for (const label of [
    '放弃这个项目',
    '重读「怎样算做完」',
    '重新登记「不许改的文件」',
    '只批准某条的核对方法',
    '把老项目升级成新版',
  ]) {
    assert.ok(text.includes(label), label)
  }
  const buttons = findAll(tree, (node) => node.type === 'button')
  assert.equal(buttons.length, 5)
  assert.deepEqual(
    buttons.map((node) => node.props.title),
    [
      '对应命令：/manager abandon',
      '对应命令：/manager criteria',
      '对应命令：/manager contract',
      '对应命令：/manager approve-criteria',
      '对应命令：/manager migrate',
    ],
  )
  // 初始没有打开任何确认块：危险动作必须先展开才可能提交。
  assert.equal(findAll(tree, (node) => node.className === 'pp-confirm').length, 0)

  const notes = findAll(tree, (node) => node.type === pure.CollapsibleNote)
  assert.equal(notes.length, 1)
  assert.match(textOf(notes[0]), /这些事也能在对话里用/)
})

test('放弃项目：理由空着不让确认，填了才让点；宿主原文失败时照实显示', () => {
  const abandon = pure.moreActions()[0]
  const base = {
    spec: abandon,
    detail: { criteria: [] },
    pending: [],
    picked: [],
    busy: false,
    result: null,
    onToggle: noop,
    onReason: noop,
    onConfirm: noop,
    onCancel: noop,
  }

  const empty = pure.moreConfirmView({ ...base, reason: '   ' })
  assert.match(textOf(empty), /不会删/)
  assert.equal(findAll(empty, (node) => node.type === 'textarea').length, 1)
  assert.equal(findAll(empty, (node) => node.type === 'button')[0].props.disabled, true)

  const emptyNotes = findAll(empty, (node) => node.type === pure.CollapsibleNote)
  assert.equal(emptyNotes.length, 1)
  assert.equal(textOf(emptyNotes[0]), abandon.confirm)

  const filled = pure.moreConfirmView({ ...base, reason: '不想做了' })
  assert.equal(findAll(filled, (node) => node.type === 'button')[0].props.disabled, false)

  const failed = pure.moreConfirmView({
    ...base,
    reason: '不想做了',
    result: { ok: false, key: 'more:abandonProject', problem: '放弃项目必须写理由' },
  })
  assert.match(textOf(failed), /放弃项目必须写理由/)

  // 宿主原话里带行话时：原话照旧显示，后面补一句人话，不替换原文。
  const jargon = pure.moreConfirmView({
    ...base,
    reason: '不想做了',
    result: { ok: false, key: 'more:abandonProject', problem: '契约文件指纹对不上' },
  })
  assert.match(textOf(jargon), /契约文件指纹对不上/)
  assert.match(textOf(jargon), /人话：/)
})

test('单独批准检查：勾选候选只来自待批准标准，没勾不让提交', () => {
  const approve = pure.moreActions().filter((action) => action.action === 'approveCriteria')[0]
  const detail = {
    criteria: [
      { id: 'AC-1', text: '能登录', pendingApproval: true },
      { id: 'AC-2', text: '能退出', pendingApproval: true },
      { id: 'AC-3', text: '已批过', pendingApproval: false },
    ],
  }
  const base = {
    spec: approve,
    detail,
    pending: pure.pendingCriteriaIds(detail),
    reason: '',
    busy: false,
    result: null,
    onToggle: noop,
    onReason: noop,
    onConfirm: noop,
    onCancel: noop,
  }

  const noPick = pure.moreConfirmView({ ...base, picked: [] })
  const boxes = findAll(noPick, (node) => node.type === 'input')
  assert.equal(boxes.length, 2, '只列待批准的两条')
  assert.match(textOf(noPick), /AC-1/)
  assert.match(textOf(noPick), /AC-2/)
  assert.doesNotMatch(textOf(noPick), /AC-3/)
  assert.equal(findAll(noPick, (node) => node.type === 'button')[0].props.disabled, true)

  const picked = pure.moreConfirmView({ ...base, picked: ['AC-2'] })
  assert.equal(findAll(picked, (node) => node.type === 'button')[0].props.disabled, false)
  assert.equal(findAll(picked, (node) => node.type === 'input')[1].props.checked, true)
})

test('没有待批准的检查时说清楚，而不是给一个空勾选框组', () => {
  const approve = pure.moreActions().filter((action) => action.action === 'approveCriteria')[0]
  const view = pure.moreConfirmView({
    spec: approve,
    detail: { criteria: [] },
    pending: [],
    reason: '',
    picked: [],
    busy: false,
    result: null,
    onToggle: noop,
    onReason: noop,
    onConfirm: noop,
    onCancel: noop,
  })

  assert.match(textOf(view), /没有要重新批准的核对方法/)
  assert.equal(findAll(view, (node) => node.type === 'input').length, 0)
})

test('行话解释：宿主原话一个字不改，只在后面补一行人话', () => {
  assert.equal(pure.plainProblem(''), '')
  assert.equal(pure.plainProblem('放弃项目必须写理由'), '放弃项目必须写理由')

  const one = pure.plainProblem('契约文件指纹对不上')
  assert.ok(one.startsWith('契约文件指纹对不上'), '原话要排在最前面，一字不改')
  assert.match(one, /\n人话：/)
  assert.match(one, /「契约」/)
  assert.match(one, /「指纹」/)

  const many = pure.plainProblem('验收标准在迁移之后要重新批准')
  assert.ok(many.startsWith('验收标准在迁移之后要重新批准'))
  assert.match(many, /「验收标准」/)
  assert.match(many, /「迁移」/)
})

test('维护动作的回执只属于提交时的那一个动作', () => {
  assert.equal(pure.moreResultOf({ key: 'more:reopenCriteria', ok: true }, 'reopenCriteria').ok, true)
  assert.equal(pure.moreResultOf({ key: 'more:abandonProject', ok: true }, 'reopenCriteria'), null)
  assert.equal(pure.moreResultOf(null, 'reopenCriteria'), null)
})

// ── 顶部「自检」抽屉 ──────────────────────────────────────

test('自检抽屉：报告原样显示，读不到就说清哪一步；全程只读、不要求会话武装', () => {
  const ready = pure.DoctorDrawer({
    state: {
      status: 'ready',
      payload: { ok: true, workspace: '/tmp', text: 'manager 自检\n\nDSH 版本：0.3.0' },
    },
    onRefresh: noop,
    onClose: noop,
  })
  assert.match(textOf(ready), /manager 自检/)
  assert.match(textOf(ready), /0\.3\.0/)
  assert.match(textOf(ready), /不用先在对话里跑过 \/manager/)
  assert.match(textOf(ready), /和 \/manager doctor 一样/)
  assert.doesNotMatch(textOf(ready), /装配|技能注册/, '自检说明同样不用行话')

  const failed = pure.DoctorDrawer({
    state: { status: 'error', problem: '连不上宿主' },
    onRefresh: noop,
    onClose: noop,
  })
  assert.match(textOf(failed), /连不上宿主/)

  const loading = pure.DoctorDrawer({ state: { status: 'loading' }, onRefresh: noop, onClose: noop })
  assert.match(textOf(loading), /正在跑自检/)

  assert.equal(pure.doctorText({ ok: true, text: '正文' }), '正文')
  assert.equal(pure.doctorText({ ok: false, problem: '读取失败' }), '读取失败')
  assert.equal(pure.doctorText(null), '')
})

// ── 顶部：固定在页面上方，按钮全在左上角 ──────────────────

test('控制区：工作区、自检、刷新都在；标题由抽屉的标题行画，这里不重复', () => {
  const head = pure.PanelHead({
    workspaces: [{ path: '/tmp/a', title: '甲', updatedAt: '2026-12-01T00:00:00.000Z' }],
    chosen: '/tmp/a',
    waitingByPath: {},
    onPick: noop,
    doctorOpen: false,
    onToggleDoctor: noop,
    onRefresh: noop,
  })

  const text = textOf(head)
  for (const label of ['工作区', '自检', '刷新']) {
    assert.ok(text.includes(label), label)
  }
  assert.doesNotMatch(text, /项目面板/, '标题已经由抽屉的标题行画了，控制区不再重复')

  const controls = findAll(head, (node) => node.props && node.props.className === 'pp-controls')
  assert.equal(controls.length, 1, '工作区 / 自检 / 刷新在同一个控制区里')
  assert.equal(
    findAll(head, (node) => node.props && node.props.className === 'pp-head-row').length,
    0,
    '上一版把按钮全挪到左边的那排；不该再有',
  )
  // AC-7：抽屉与标题行不加白底与分隔线。
  assert.doesNotMatch(pure.pageCss, /\.pp-head\{[^}]*border-bottom/, '控制区不加分隔线')
})

test('自检抽屉：按钮在左边，右上角留给窗口按钮', () => {
  const drawer = pure.DoctorDrawer({
    state: { status: 'ready', payload: { ok: true, text: '正文' } },
    onRefresh: noop,
    onClose: noop,
  })

  // 标题行里不再放按钮：它贴着屏幕右边，右上角正是窗口按钮的位置。
  const head = findAll(drawer, (node) => node.props && node.props.className === 'pp-drawer-head')
  assert.equal(head.length, 1)
  assert.equal(findAll(head[0], (node) => node.type === 'button').length, 0, '标题行里不放按钮')

  // 按钮单独一行，靠左；顺序是「重新自检」「关闭」。
  const actions = findAll(drawer, (node) => node.props && node.props.className === 'pp-drawer-actions')
  assert.equal(actions.length, 1, '抽屉的按钮要有一个自己的行')
  const buttons = findAll(actions[0], (node) => node.type === 'button')
  assert.deepEqual(buttons.map((node) => textOf(node)), ['重新自检', '关闭'])

  assert.match(pure.pageCss, /\.pp-drawer-actions\{[^}]*flex-wrap/)
})

test('抽屉里的面板分成「控制区 + 自己的滚动区」，不是整页一起滚', () => {
  assert.match(pure.pageCss, /\.pp-embed\{[^}]*display:flex/)
  assert.match(pure.pageCss, /\.pp-embed\{[^}]*flex-direction:column/)
  assert.match(pure.pageCss, /\.pp-scroll\{[^}]*overflow-y:auto/)
  assert.match(pure.pageCss, /\.pp-scroll-box\{[^}]*overflow-y:auto/)
})

// ── 两块列表：标准 / 活再多也能自己下滑 ────────────────────

test('怎样算做完：条目装进可下滑的框，标题留在框外', () => {
  const tree = pure.renderCriteria(
    [
      { id: 'AC-1', text: '能登录', check: '命令 node test', covering: ['P1'], pendingApproval: false },
      { id: 'AC-2', text: '能退出', check: '判断型', covering: [], pendingApproval: true },
    ],
    [],
  )

  const boxes = findAll(tree, (node) => node.props && node.props.className === 'pp-scroll-box')
  assert.equal(boxes.length, 1, '标准列表要有一个自己的滚动框')
  assert.match(textOf(boxes[0]), /AC-1/)
  assert.match(textOf(boxes[0]), /AC-2/)
  assert.doesNotMatch(textOf(boxes[0]), /怎样算做完/, '标题不该跟着列表一起滚')

  const notes = findAll(tree, (node) => node.type === pure.CollapsibleNote)
  assert.equal(notes.length, 1, '只有区块导语进入折叠组件')
  assert.match(textOf(notes[0]), /你们说好的条件/)
  assert.equal(findAll(boxes[0], (node) => node.type === pure.CollapsibleNote).length, 0, '导语不在滚动列表里')
  assert.match(pure.pageCss, /\.pp-note-clamp\{[^}]*-webkit-line-clamp:3/)

  const blocks = findAll(tree, (node) => node.type === pure.CollapsibleBlock)
  assert.equal(blocks.length, 2, '每张 AC 卡一个正文折叠体')
  assert.ok(blocks.every((node) => !textOf(node).includes('能登录') && !textOf(node).includes('能退出')), 'AC 标题行留在折叠体外')
  assert.ok(blocks.some((node) => textOf(node).includes('怎么核对：命令 node test')))
  assert.match(pure.pageCss, /\.pp-fold-body\{[^}]*max-height:calc\(/)

  const longBlock = '卡片正文'.repeat(30)
  const closedBlock = pure.blockView({ children: longBlock, overflowing: true, open: false })
  const closedBody = findAll(closedBlock, (node) => node.props && /pp-fold-body/.test(node.props.className || ''))[0]
  assert.ok(closedBody, '块级折叠体要画出来')
  assert.doesNotMatch(closedBody.props.className, /is-open/)
  assert.equal(textOf(closedBody), longBlock)
  const closedBlockButton = findAll(closedBlock, (node) => node.type === 'button')[0]
  assert.equal(closedBlockButton.props['aria-expanded'], false)
  assert.match(textOf(closedBlockButton), /^展开全文\s*$/)
  const openedBlock = pure.blockView({ children: longBlock, overflowing: true, open: true })
  const openedBody = findAll(openedBlock, (node) => node.props && /pp-fold-body/.test(node.props.className || ''))[0]
  assert.match(openedBody.props.className, /is-open/)
  const openedBlockButton = findAll(openedBlock, (node) => node.type === 'button')[0]
  assert.equal(openedBlockButton.props['aria-expanded'], true)
  assert.match(textOf(openedBlockButton), /^收起\s*$/)
  const shortBlock = pure.blockView({ children: '短正文', overflowing: false, open: false })
  assert.equal(findAll(shortBlock, (node) => node.type === 'button').length, 0, '没被截断就不给下箭头')

  // 折叠组件本身：超三行才有下箭头；默认夹住，展开去掉夹子，再点收起。
  const longText = '这是一段需要折叠的说明。'.repeat(30)
  const closed = pure.noteView({ text: longText, overflowing: true, open: false })
  const closedParagraph = findAll(closed, (node) => node.type === 'p')[0]
  const closedButton = findAll(closed, (node) => node.type === 'button')[0]
  assert.match(closedParagraph.props.className, /pp-note-clamp/)
  assert.equal(textOf(closedParagraph), longText)
  assert.equal(closedButton.props['aria-expanded'], false)
  assert.match(textOf(closedButton), /^展开全文\s*$/)
  const opened = pure.noteView({ text: longText, overflowing: true, open: true })
  assert.doesNotMatch(findAll(opened, (node) => node.type === 'p')[0].props.className, /pp-note-clamp/)
  const openedButton = findAll(opened, (node) => node.type === 'button')[0]
  assert.equal(openedButton.props['aria-expanded'], true)
  assert.match(textOf(openedButton), /^收起\s*$/)
  const short = pure.noteView({ text: '短说明', overflowing: false, open: false })
  assert.equal(findAll(short, (node) => node.type === 'button').length, 0, '没被截断就不给下箭头')

  // 项目目标也是说明性文字，走同一个折叠组件。
  const detailTree = pure.renderDetail(
    {
      problems: {},
      project: { name: '演示', phaseLabel: '执行', goal: '项目目标说明', slug: 'demo' },
      updatedAt: '',
      decision: null,
      criteria: [],
      retiredCriteria: [],
      overallCheck: null,
      parts: [],
      approvals: [],
      acceptanceStage: { state: 'none' },
      slug: 'demo',
    },
    { mode: 'idle', reason: '', busy: false, result: null, setMode: noop, setReason: noop, submit: noop },
    { submit: noop, busy: false, result: null },
  )
  const detailNotes = findAll(detailTree, (node) => node.type === pure.CollapsibleNote)
  assert.ok(detailNotes.some((node) => textOf(node) === '项目目标说明'), '项目目标走折叠组件')
})

test('分成哪几块活：条目装进可下滑的框，标题留在框外', () => {
  const tree = pure.renderParts([
    {
      id: 'P1',
      title: '甲',
      statusLabel: '未开始',
      attempts: 0,
      dependsOn: [],
      evidence: 'test',
      files: ['a.js'],
      stray: [],
      strayUnchecked: false,
      review: null,
    },
  ])

  const boxes = findAll(tree, (node) => node.props && node.props.className === 'pp-scroll-box')
  assert.equal(boxes.length, 1, '部分列表要有一个自己的滚动框')
  assert.match(textOf(boxes[0]), /P1/)
  assert.doesNotMatch(textOf(boxes[0]), /分成哪几块活/, '标题不该跟着列表一起滚')

  const notes = findAll(tree, (node) => node.type === pure.CollapsibleNote)
  assert.equal(notes.length, 1)
  assert.match(textOf(notes[0]), /每一块活交给一个子对话去做/)

  const blocks = findAll(tree, (node) => node.type === pure.CollapsibleBlock)
  assert.equal(blocks.length, 1, '每张 P 卡一个正文折叠体')
  assert.match(textOf(blocks[0]), /要交的证据：test/)
  assert.doesNotMatch(textOf(blocks[0]), /^P1/, 'P 卡标题行留在折叠体外')
})

// ── 0.7.0：会话头入口按钮 + 右侧覆盖式抽屉 ─────────────────────

/**
 * 抽屉里的面板要走宿主注入的标准 props：假一份工作区快照 + 会话快照。
 * 当前会话（主视图 retain 着的那个）排在第二个工作区里 —— 默认不该选「最近有活动」的那个。
 */
const CURRENT_SESSION = 'session-current'
const CURRENT_PATH = '/tmp/b'

const WORKSPACE_SNAPSHOT = {
  items: [
    { path: '/tmp/a', title: '甲', sessionIds: ['session-old'], updatedAt: '2026-12-01T00:00:00.000Z' },
    { path: CURRENT_PATH, title: '乙', sessionIds: [CURRENT_SESSION], updatedAt: '2026-11-01T00:00:00.000Z' },
  ],
}

const SESSION_SNAPSHOT = {
  byId: {
    [CURRENT_SESSION]: { id: CURRENT_SESSION, retainedBy: { mainView: 1 } },
    'session-background': { id: 'session-background', retainedBy: { mainView: 0 } },
  },
}

function fakeUseWorkspaces(selector) {
  return selector(WORKSPACE_SNAPSHOT)
}

function fakeUseSessions(selector) {
  return selector(SESSION_SNAPSHOT)
}

/** 抽屉组件要的标准 props：宿主两个快照钩子，用例可按需要换掉其中一个。 */
function drawerProps(overrides) {
  return Object.assign(
    { useWorkspaces: fakeUseWorkspaces, useSessions: fakeUseSessions },
    overrides || {},
  )
}

/** 每个用例前后都回到「抽屉关着、没有东西在等」的起点，用例之间不互相喂状态。 */
function resetDrawer() {
  pure.setDrawerOpen(false)
  pure.publishWaiting({})
}

function findButton(tree, label) {
  return findAll(tree, (node) => node.type === 'button' && textOf(node) === label)[0]
}

function findClass(tree, className) {
  return findAll(tree, (node) => node.props && node.props.className === className)
}

test('会话头按钮：名字是「项目面板」，点一下开合抽屉', () => {
  resetDrawer()
  try {
    const closed = pure.PanelButton({})
    const button = findAll(closed, (node) => node.type === 'button')[0]
    assert.ok(button, '会话头要有按钮')
    assert.match(textOf(button), /项目面板/)
    assert.equal(button.props['aria-expanded'], false, '关着时 aria-expanded 是 false')

    button.props.onClick()
    assert.equal(pure.drawerOpen(), true, '点一下要开')

    const opened = findAll(pure.PanelButton({}), (node) => node.type === 'button')[0]
    assert.equal(opened.props['aria-expanded'], true, '开着时 aria-expanded 是 true')
    assert.match(opened.props.className, /is-active/, '开着时按钮要标出当前状态')

    opened.props.onClick()
    assert.equal(pure.drawerOpen(), false, '再点一下要收')
  } finally {
    resetDrawer()
  }
})

test('会话头按钮：图标就是侧栏原来那个（窗口＋等待点），透明底、无边框', () => {
  resetDrawer()
  try {
    const button = findAll(pure.PanelButton({}), (node) => node.type === 'button')[0]
    const icons = findAll(button, (node) => node.type === pure.PanelIcon)
    assert.equal(icons.length, 1, '按钮里的图标就是侧栏原来那个 PanelIcon')
    assert.equal(icons[0].props.size, 16, '图标尺寸与侧栏那枚一致')

    // 点画在图标里面（与侧栏同一个实现），不再另画一个 span。
    assert.equal(
      findAll(pure.PanelIcon({ size: 16 }), (node) => node.type === 'circle').length,
      0,
      '没有东西在等时图标里不带点',
    )
    pure.publishWaiting({ A: true })
    const lit = pure.PanelIcon({ size: 16 })
    assert.equal(findAll(lit, (node) => node.type === 'circle').length, 1, '有东西在等时图标里带一个点')
    assert.equal(findAll(lit, (node) => node.type === 'rect').length, 1, '图标仍是窗口，不是另画一个点')
    assert.equal(
      findAll(pure.PanelButton({}), (node) => node.props && node.props.className === 'pp-header-dot').length,
      0,
      '不再另画一个点，点就在图标里',
    )

    // AC-7：按钮背景透明、无边框，hover 只加很轻的底色。
    assert.match(pure.pageCss, /\.pp-header-btn\{[^}]*border:none/)
    assert.match(pure.pageCss, /\.pp-header-btn\{[^}]*background:transparent/)
    assert.match(pure.pageCss, /\.pp-header-btn:hover\{[^}]*background:color-mix/)
  } finally {
    resetDrawer()
  }
})

test('抽屉：关着不画浮层；打开 portal 到 body，复用同一个 Panel', () => {
  resetDrawer()
  try {
    const closed = pure.PanelDrawer(drawerProps())
    assert.ok(closed, '外壳一直挂在浮层槽里（面板样式跟着它），关着时不画浮层')
    assert.equal(findClass(closed, 'pp-overlay').length, 0, '关着时不该占页面')

    pure.setDrawerOpen(true)
    const tree = pure.PanelDrawer(drawerProps())
    assert.ok(tree, '打开时要渲染')

    // AC-7：shell.overlay 那层只有 z-index 20，窄屏的右侧栏会压住它 —— 必须 portal 到 body。
    assert.equal(portalCalls[portalCalls.length - 1], document.body, '抽屉 portal 到 document.body')
    const overlay = findClass(tree, 'pp-overlay')[0]
    assert.ok(overlay, '打开时画在整页浮层里')
    assert.equal(findClass(tree, 'pp-overlay-scrim').length, 1, '抽屉外面有一层可点的遮罩')
    const drawer = findClass(tree, 'pp-drawer-panel')
    assert.equal(drawer.length, 1, '抽屉自己贴屏幕右边')
    assert.match(textOf(drawer[0]), /项目面板/, '抽屉有自己的标题行')
    assert.ok(findButton(tree, '关闭'), '标题行里有关闭按钮')

    const notes = findAll(tree, (node) => node.type === pure.CollapsibleNote)
    assert.equal(notes.length, 1, '抽屉导语走折叠组件')
    assert.match(textOf(notes[0]), /项目做到哪一步/)

    const panels = findAll(tree, (node) => node.type === pure.Panel)
    assert.equal(panels.length, 1, '内容复用同一个 Panel 组件')
    assert.equal(
      panels[0].props.defaultWorkspace,
      CURRENT_PATH,
      '工作区默认当前会话所在的那个（不是最近有活动的「甲」）',
    )
    assert.equal(panels[0].props.useWorkspaces, fakeUseWorkspaces, '宿主注入的 useWorkspaces 要原样传进去')
  } finally {
    resetDrawer()
  }
})

test('抽屉：认不出当前会话的工作区时，明说会用「最近有活动」', () => {
  resetDrawer()
  try {
    pure.setDrawerOpen(true)
    const known = textOf(pure.PanelDrawer(drawerProps()))
    assert.doesNotMatch(known, /没认出当前会话所在的工作区/, '认得出就不说这句')
    assert.match(known, /项目做到哪一步/, '抽屉标题行保留面板的说明')

    // 会话列表拿不到（老宿主 / 测试环境）：退回最近有活动，并把退路说清楚。
    const fallback = textOf(pure.PanelDrawer(drawerProps({ useSessions: null })))
    assert.match(fallback, /没认出当前会话所在的工作区/)
  } finally {
    resetDrawer()
  }
})

test('抽屉的三种关闭：关闭按钮、点抽屉外遮罩、Esc 走同一个关闭动作', () => {
  resetDrawer()
  try {
    pure.setDrawerOpen(true)
    const tree = pure.PanelDrawer(drawerProps())
    const close = findButton(tree, '关闭')
    const scrim = findClass(tree, 'pp-overlay-scrim')[0]
    // 同一个动作：两处绑的是同一个函数，不是各写一份。
    assert.equal(close.props.onClick, scrim.props.onClick, '关闭按钮与遮罩共用一个关闭动作')

    scrim.props.onClick()
    assert.equal(pure.drawerOpen(), false, '点抽屉外面要收起')
    assert.equal(findClass(pure.PanelDrawer(drawerProps()), 'pp-overlay').length, 0, '收起后浮层不再画')

    pure.setDrawerOpen(true)
    findButton(pure.PanelDrawer(drawerProps()), '关闭').props.onClick()
    assert.equal(pure.drawerOpen(), false, '关闭按钮要收起')

    pure.setDrawerOpen(true)
    assert.equal(pure.drawerKeyDown({ key: 'Escape' }), true, 'Esc 要被认出来')
    assert.equal(pure.drawerOpen(), false, 'Esc 要收起')
    assert.equal(pure.drawerKeyDown({ key: 'Enter' }), false, '别的键不该收起抽屉')
    assert.equal(pure.drawerKeyDown(null), false)
    assert.equal(pure.drawerOpen(), false)
  } finally {
    resetDrawer()
  }
})

test('开合 store：默认关着，来回切换两次回到原样', () => {
  resetDrawer()
  try {
    assert.equal(pure.drawerOpen(), false, '默认是关着的')
    pure.toggleDrawer()
    assert.equal(pure.drawerOpen(), true)
    pure.toggleDrawer()
    assert.equal(pure.drawerOpen(), false, '连点两次回到关着')
    pure.setDrawerOpen(true)
    pure.setDrawerOpen(true)
    assert.equal(pure.drawerOpen(), true, '重复置为开不会报错')
    pure.closeDrawer()
    assert.equal(pure.drawerOpen(), false)
  } finally {
    resetDrawer()
  }
})

test('抽屉里的面板只画内容：控制区、滚动区都在，整页容器不再画', () => {
  const panel = pure.Panel({ useWorkspaces: fakeUseWorkspaces })
  assert.equal(findClass(panel, 'pp-embed').length, 1, '面板只交给抽屉那层壳')
  assert.equal(findClass(panel, 'pp-page').length, 0, '中央栏面板页已经删掉')
  assert.equal(findClass(panel, 'pp-scroll').length, 1, '内容区还是自己滚')

  // 控制区照旧在；标题由抽屉的标题行画，面板头不再重复。
  const headElement = findAll(panel, (node) => node.type === pure.PanelHead)[0]
  assert.ok(headElement, '控制区还在')
  assert.equal(headElement.props.embedded, undefined, '不再有「整页 / 抽屉」两种外壳')
})

test('工作区默认当前会话：认得出就用它，认不出才交回「最近有活动」', () => {
  assert.equal(pure.mainSessionId(SESSION_SNAPSHOT), CURRENT_SESSION, '取主视图 retain 着的那个会话')
  assert.equal(pure.sessionWorkspacePath(WORKSPACE_SNAPSHOT, CURRENT_SESSION), CURRENT_PATH)
  assert.equal(pure.sessionWorkspacePath(WORKSPACE_SNAPSHOT, null), null, '没有会话就认不出工作区')

  assert.equal(pure.defaultWorkspacePath(WORKSPACE_SNAPSHOT.items, CURRENT_PATH), CURRENT_PATH, '当前会话的工作区优先')
  assert.equal(pure.defaultWorkspacePath(WORKSPACE_SNAPSHOT.items, '/tmp/gone'), null, '它已经不在列表里就交回退路')
  assert.equal(pure.defaultWorkspacePath(WORKSPACE_SNAPSHOT.items, null), null, '认不出就交回退路')

  // 没有主视图会话 / 没有列表：返回 null，不猜。
  assert.equal(pure.mainSessionId({ byId: { s: { id: 's', retainedBy: { mainView: 0 } } } }), null)
  assert.equal(pure.mainSessionId(null), null)
  assert.equal(pure.sessionWorkspacePath(null, CURRENT_SESSION), null)
})

test('抽屉从标题栏下面开始、贴右边、满高、内部滚动，背景融进页面（AC-7）', () => {
  // 顶部让开窗口标题栏：不试图盖住原生窗口按钮（它们不在网页层里）。
  assert.match(pure.pageCss, /\.pp-overlay\{[^}]*position:fixed/)
  assert.match(pure.pageCss, /\.pp-overlay\{[^}]*top:var\(--dsh-frame-chrome-top,0px\)/)
  assert.match(pure.pageCss, /\.pp-overlay\{[^}]*bottom:0/)
  assert.match(pure.pageCss, /\.pp-overlay\{[^}]*z-index:1000/)
  assert.match(pure.pageCss, /\.pp-overlay\{[^}]*justify-content:flex-end/)
  // 背景融进页面：不加白底、不加分隔线。
  assert.match(pure.pageCss, /\.pp-drawer-panel\{[^}]*background:var\(--dsw-alias-bg-base/)
  assert.doesNotMatch(pure.pageCss, /\.pp-drawer-panel\{[^}]*border-left/, '抽屉不加左侧分隔线')
  assert.doesNotMatch(pure.pageCss, /\.pp-panel-head\{[^}]*border-bottom/, '标题行不加分隔线')
  // 宽度、满高、内部滚动。
  assert.match(pure.pageCss, /\.pp-drawer-panel\{[^}]*width:min\(720px,92vw\)/)
  assert.match(pure.pageCss, /\.pp-drawer-panel\{[^}]*height:100%/)
  assert.match(pure.pageCss, /\.pp-drawer-panel\{[^}]*flex-direction:column/)
  assert.match(pure.pageCss, /\.pp-panel-body\{[^}]*flex:1/)
  assert.match(pure.pageCss, /@keyframes pp-slide-in/)
  // 窄窗口里列表与详情上下排，不让 240px 的列表把详情挤成一条缝。
  assert.match(pure.pageCss, /@media \(max-width:560px\)\{\.pp-embed \.pp-body\{flex-direction:column\}/)
})

test('客户端注册：入口只剩会话头按钮，中央栏页与侧栏入口都不再注册（AC-4）', () => {
  const injected = []
  const registrations = []
  const cleanups = []

  const ctx = {
    effect(callback, label) {
      const dispose = callback()
      if (typeof dispose === 'function') cleanups.push({ label, dispose })
      return dispose
    },
    locale: {
      register() {
        return function () {}
      },
      bind() {
        return function (key) {
          return key
        }
      },
    },
    slots: {
      inject(name, callback) {
        injected.push(name)
        return callback()
      },
      register(spec, Component) {
        registrations.push({ spec, Component })
        return function () {}
      },
    },
  }

  try {
    plugin.apply(ctx)
  } finally {
    // apply 起了全局扫描（定时器 + focus 监听）：收尾必须停掉，否则 node test/run.js 退不出去。
    for (const item of cleanups) item.dispose()
  }

  assert.deepEqual(
    injected,
    ['conversation.session.header.utilities', 'shell.overlay'],
    '只注册两个槽：会话头按钮与整页浮层里的抽屉',
  )

  const byName = {}
  for (const item of registrations) byName[item.spec.name] = item

  // AC-4：入口只剩右上角这一个 —— 中央栏面板页与侧栏条目都不再注册。
  assert.equal(byName.main, undefined, '中央栏不再注册面板页')
  assert.equal(byName['sidebar.panellist'], undefined, '侧栏不再注册「项目面板」')

  // 留下来的两个槽：会话头按钮与整页浮层里的抽屉。
  assert.equal(byName['conversation.session.header.utilities'].Component, pure.PanelButton)
  assert.equal(byName['shell.overlay'].Component, pure.PanelDrawer)

  // id 各自独立，也不再用原来的 'project-panel'（那是中央栏 / 侧栏的键）。
  const headerId = byName['conversation.session.header.utilities'].spec.id
  const drawerId = byName['shell.overlay'].spec.id
  assert.notEqual(headerId, 'project-panel')
  assert.notEqual(drawerId, 'project-panel')
  assert.notEqual(headerId, drawerId)
  for (const name of ['conversation.session.header.utilities', 'shell.overlay']) {
    assert.equal(typeof byName[name].spec.id, 'string')
    assert.ok(byName[name].spec.id.length > 0)
  }
})

// ── 检查声明：面板标准区、计划批准卡、单独批准确认 ──────────────

test('怎样算做完：每条检查画出声明原文，旧检查标「旧检查」', () => {
  const tree = pure.renderCriteria(
    [
      {
        id: 'AC-1',
        text: '能登录',
        check: '命令 node test',
        covering: ['P1'],
        pendingApproval: false,
        claims: [
          { key: 'proves', label: '证明了什么', text: 'node test 退出码为 0', missing: false },
          { key: 'notProves', label: '没证明什么', text: '没验证界面交互', missing: false },
        ],
      },
      {
        id: 'AC-2',
        text: '能退出',
        check: '判断型',
        covering: ['P2'],
        pendingApproval: false,
        claims: [
          {
            key: 'lookFor',
            label: '请你看什么',
            text: '未写明请你看什么（旧检查）',
            missing: true,
          },
        ],
      },
    ],
    [],
  )

  const text = textOf(tree)
  assert.match(text, /证明了什么：node test 退出码为 0/)
  assert.match(text, /没证明什么：没验证界面交互/)
  assert.match(text, /请你看什么：未写明请你看什么（旧检查）/)
})

test('计划批准卡摊开每条检查与声明原文，写明同意计划 = 同意每条检查及其声明', () => {
  const detail = {
    decision: {
      kind: 'approve-plan',
      partsCount: 1,
      criteriaCount: 2,
      criteria: [
        {
          id: 'AC-1',
          text: '能登录',
          check: '命令 node test',
          claims: [
            { key: 'proves', label: '证明了什么', text: 'node test 退出码为 0', missing: false },
            { key: 'notProves', label: '没证明什么', text: '没验证浏览器里的界面', missing: false },
          ],
        },
        {
          id: 'AC-2',
          text: '能退出',
          check: '判断型',
          claims: [
            { key: 'lookFor', label: '请你看什么', text: '看退出后的页面', missing: false },
          ],
        },
      ],
      actions: {
        yes: { action: 'approvePlan' },
        no: { action: 'rejectPlan', requiresReason: true },
      },
    },
  }

  const spec = pure.gateSpec(detail)
  assert.equal(spec.criteria.length, 2)
  assert.match(spec.text, /同意计划 = 同意每条检查及其声明/)

  const gate = {
    mode: 'idle',
    reason: '',
    busy: false,
    result: null,
    setMode: noop,
    setReason: noop,
    submit: noop,
  }
  const text = textOf(pure.renderGate(detail, gate))
  assert.match(text, /AC-1/)
  assert.match(text, /证明了什么：node test 退出码为 0/)
  assert.match(text, /没证明什么：没验证浏览器里的界面/)
  assert.match(text, /请你看什么：看退出后的页面/)
  assert.match(text, /同意计划 = 同意每条检查及其声明/)
  assert.match(text, /同意，开始执行/)

  const gateTree = pure.renderGate(detail, gate)
  const notes = findAll(gateTree, (node) => node.type === pure.CollapsibleNote)
  assert.equal(notes.length, 1, '只有裁决说明进入折叠组件')
  assert.match(textOf(notes[0]), /这份计划把活分成/)
  assert.doesNotMatch(textOf(notes[0]), /证明了什么：/, '检查声明不进折叠组件')
  assert.match(text, /证明了什么：node test 退出码为 0/)
})

test('单独批准检查：每条待批准项的声明先摊开，再让人点批准', () => {
  const approve = pure.moreActions().filter((action) => action.action === 'approveCriteria')[0]
  const detail = {
    criteria: [
      {
        id: 'AC-1',
        text: '能登录',
        pendingApproval: true,
        claims: [
          { key: 'proves', label: '证明了什么', text: 'node test 退出码为 0', missing: false },
          { key: 'notProves', label: '没证明什么', text: '没验证界面交互', missing: false },
        ],
      },
    ],
  }

  const view = pure.moreConfirmView({
    spec: approve,
    detail,
    pending: pure.pendingCriteriaIds(detail),
    picked: ['AC-1'],
    reason: '',
    busy: false,
    result: null,
    onToggle: noop,
    onReason: noop,
    onConfirm: noop,
    onCancel: noop,
  })

  const text = textOf(view)
  assert.match(text, /AC-1/)
  assert.match(text, /证明了什么：node test 退出码为 0/)
  assert.match(text, /没证明什么：没验证界面交互/)
})

// ── 整体核对：标准区、计划批准卡与重批说明 ──────────────────

const OVERALL_VIEW = {
  command: 'node test/run.js',
  check: '命令 node test/run.js',
  missing: false,
  claims: [
    { key: 'proves', label: '证明了什么', text: 'node test/run.js 退出码 0 且输出 pass 12', missing: false },
    { key: 'notProves', label: '没证明什么', text: '没验证真实界面交互', missing: false },
  ],
}

test('怎样算做完：整体核对画出命令与声明，旧检查与刚改过都标出来', () => {
  const freshTree = pure.renderCriteria([], [], OVERALL_VIEW, false)
  const fresh = textOf(freshTree)
  assert.match(fresh, /整体核对/)
  assert.match(fresh, /项目级命令检查，不占 AC 编号/)
  assert.match(fresh, /怎么核对：命令 node test\/run\.js/)
  assert.match(fresh, /证明了什么：node test\/run\.js 退出码 0 且输出 pass 12/)
  assert.match(fresh, /没证明什么：没验证真实界面交互/)
  assert.doesNotMatch(fresh, /缺声明|刚改过/)

  const freshBlocks = findAll(freshTree, (node) => node.type === pure.CollapsibleBlock)
  assert.equal(freshBlocks.length, 1)
  assert.match(textOf(freshBlocks[0]), /怎么核对：命令 node test\/run\.js/)
  assert.doesNotMatch(textOf(freshBlocks[0]), /^整体核对/, '标题行留在折叠体外')

  // 整体核对刚改过：标准区指出计划批准失效、怎么重批，并说清已有的批准不被重置。
  const pending = textOf(pure.renderCriteria([], [], OVERALL_VIEW, true))
  assert.match(pending, /整体核对刚改过，当前计划批准已失效/)
  assert.match(pending, /重新点头|重新批准/)
  assert.match(pending, /已有逐条检查的批准与「需重验」不会被重置/)

  // 旧项目只有命令：不能冒充写全了声明。
  const oldView = {
    command: 'node test/run.js',
    check: '命令 node test/run.js',
    missing: true,
    claims: [
      { key: 'proves', label: '证明了什么', text: '未声明证明范围（旧检查）', missing: true },
      { key: 'notProves', label: '没证明什么', text: '未声明证明范围（旧检查）', missing: true },
    ],
  }
  const old = textOf(pure.renderCriteria([], [], oldView, false))
  assert.match(old, /证明了什么：未声明证明范围（旧检查）/)
  assert.match(old, /没证明什么：未声明证明范围（旧检查）/)
  assert.match(old, /整体核对还缺声明/)
  assert.match(old, /再重新批准计划/)
})

test('计划批准卡摊开整体核对；重批时说明只重钉整体核对、不重置已有批准', () => {
  const detail = {
    decision: {
      kind: 'approve-plan',
      partsCount: 1,
      criteriaCount: 1,
      criteria: [
        {
          id: 'AC-1',
          text: '能登录',
          check: '命令 node test',
          claims: [
            { key: 'proves', label: '证明了什么', text: 'node test 退出码为 0', missing: false },
            { key: 'notProves', label: '没证明什么', text: '没验证界面', missing: false },
          ],
        },
      ],
      overallCheck: OVERALL_VIEW,
      verifyPending: true,
      actions: {
        yes: { action: 'approvePlan' },
        no: { action: 'rejectPlan', requiresReason: true },
      },
    },
  }

  const spec = pure.gateSpec(detail)
  assert.equal(spec.overallCheck.command, 'node test/run.js')
  assert.equal(spec.verifyPending, true)
  assert.match(spec.text, /整体核对也随计划一起批准/)
  assert.match(spec.text, /这次要重新批准计划/)
  assert.match(spec.text, /已有逐条检查的批准与「需重验」状态不会被重置/)

  const gate = {
    mode: 'idle',
    reason: '',
    busy: false,
    result: null,
    setMode: noop,
    setReason: noop,
    submit: noop,
  }
  const text = textOf(pure.renderGate(detail, gate))
  assert.match(text, /整体核对（项目级命令检查，不占 AC 编号）/)
  assert.match(text, /怎么核对：命令 node test\/run\.js/)
  assert.match(text, /证明了什么：node test\/run\.js 退出码 0 且输出 pass 12/)
  assert.match(text, /没证明什么：没验证真实界面交互/)
  assert.match(text, /AC-1/)
  assert.match(text, /同意计划 = 同意每条检查及其声明/)
  assert.match(text, /同意，开始执行/)
})

// ── 最近检查与确认卡：结果 + 当时声明快照 ────────────────────

const PASS_VIEW = checkResultView({
  id: 'AC-1',
  ok: true,
  detail: '命令 check → 退出码 0（期望 0）\n输出：ok',
  snapshot: { kind: 'machine', proves: '命令 check 退出码 0', notProves: '没验证界面' },
})
const FAIL_VIEW = checkResultView({
  id: 'AC-1',
  ok: false,
  detail: '命令 check → 退出码 1（期望 0）\n输出：boom',
  snapshot: { kind: 'machine', proves: '命令 check 退出码 0', notProves: '没验证界面' },
})
const JUDGED_VIEW = checkResultView({
  id: 'AC-2',
  ok: true,
  judged: true,
  detail: '判断型：留给你亲眼判断',
  snapshot: { kind: 'judgement', lookFor: '打开面板看按钮文案' },
})
const OLD_VIEW = checkResultView({
  id: 'AC-1',
  ok: true,
  detail: '命令 check → 退出码 0（期望 0）',
})

function aPart(latestCheck) {
  return {
    id: 'P1',
    title: '做登录页',
    evidence: 'test',
    files: ['a.js'],
    dependsOn: [],
    status: 'accepted',
    statusLabel: '验收通过',
    attempts: 1,
    stray: [],
    strayUnreliable: false,
    strayUnchecked: false,
    review: { architecture: [], standards: [], spec: [] },
    latestCheck,
  }
}

function idleGate() {
  return {
    mode: 'idle',
    reason: '',
    busy: false,
    result: null,
    setMode: noop,
    setReason: noop,
    submit: noop,
  }
}

test('分成哪几块活：最近一次检查画出结果、当时声明与旧记录标记', () => {
  const freshTree = pure.renderParts([
    aPart({
      attempt: 1,
      at: '2026-11-23T06:00:00.000Z',
      status: 'accepted',
      statusLabel: '验收通过',
      checks: [PASS_VIEW],
    }),
  ])
  const fresh = textOf(freshTree)
  assert.match(fresh, /最近一次检查（第 1 次 · 验收通过）/)
  assert.match(fresh, /AC-1\s+通过/)
  assert.match(fresh, /证明了什么：命令 check 退出码 0/)
  assert.match(fresh, /没证明什么：没验证界面/)
  assert.match(fresh, /明细：命令 check → 退出码 0/)

  const freshBlocks = findAll(freshTree, (node) => node.type === pure.CollapsibleBlock)
  assert.equal(freshBlocks.length, 1)
  assert.match(textOf(freshBlocks[0]), /最近一次检查（第 1 次 · 验收通过）/)
  assert.match(textOf(freshBlocks[0]), /证明了什么：命令 check 退出码 0/)

  const old = textOf(
    pure.renderParts([
      aPart({ attempt: 1, status: 'accepted', statusLabel: '验收通过', checks: [OLD_VIEW] }),
    ]),
  )
  assert.match(old, /旧记录未保存检查声明/)
  assert.match(old, /旧记录没有保存当时的检查声明/)
  assert.doesNotMatch(old, /本次通过：检查证明的是/)

  const failed = textOf(
    pure.renderParts([
      aPart({ attempt: 1, status: 'returned', statusLabel: '验收不通过', checks: [FAIL_VIEW] }),
    ]),
  )
  assert.match(failed, /AC-1\s+不通过/)
  assert.match(failed, /当时打算证明什么：命令 check 退出码 0/)
  assert.match(failed, /本次未通过，因此没有证明它/)
  assert.doesNotMatch(failed, /(?:^|\s)证明了什么：/, '失败时不能把未证明的写成已证明')
})

test('待确认卡摊开当时检查结果与声明快照：判断型只提示请你看什么', () => {
  const detail = {
    decision: {
      kind: 'confirm-part',
      partId: 'P1',
      title: '做界面',
      summary: '检查全过，待你确认：AC-2',
      evidence: ['docs/a.png'],
      checks: [PASS_VIEW, JUDGED_VIEW],
      actions: {
        yes: { action: 'confirmPart', partId: 'P1' },
        no: { action: 'declinePart', partId: 'P1', requiresReason: true },
      },
    },
  }

  const spec = pure.gateSpec(detail)
  assert.equal(spec.checks.length, 2)
  assert.equal(spec.checks[1].stateLabel, '待你确认')

  const text = textOf(pure.renderGate(detail, idleGate()))
  assert.match(text, /AC-1\s+通过/)
  assert.match(text, /证明了什么：命令 check 退出码 0/)
  assert.match(text, /没证明什么：没验证界面/)
  assert.match(text, /AC-2\s+待你确认/)
  assert.match(text, /请你看什么：打开面板看按钮文案/)
  assert.doesNotMatch(text, /AC-2 通过/)
  assert.match(text, /确认完成/)
})

test('多块活同时待确认：每张卡各带自己的检查结果与声明快照，不只给第一块', () => {
  const detail = {
    decision: {
      kind: 'confirm-part',
      candidates: [
        { partId: 'P1', title: '甲', summary: '甲好了', evidence: [], checks: [PASS_VIEW] },
        { partId: 'P2', title: '乙', summary: '乙好了', evidence: [], checks: [JUDGED_VIEW] },
      ],
      actions: {
        yes: { action: 'confirmPart' },
        no: { action: 'declinePart', requiresReason: true },
      },
    },
  }

  const spec = pure.gateSpec(detail)
  assert.equal(spec.cards.length, 2)
  assert.deepEqual(
    spec.cards.map((card) => [card.partId, card.checks.length]),
    [
      ['P1', 1],
      ['P2', 1],
    ],
  )
  assert.deepEqual(
    spec.cards.map((card) => card.checks[0].id),
    ['AC-1', 'AC-2'],
  )

  const text = textOf(pure.renderGate(detail, idleGate()))
  assert.match(text, /证明了什么：命令 check 退出码 0/)
  assert.match(text, /请你看什么：打开面板看按钮文案/)
})

test('收尾确认卡与收尾进度都画出 AC 检查与整体核对的声明快照', () => {
  const overall = overallResultView({
    command: 'check',
    ok: true,
    code: 0,
    snapshot: {
      kind: 'machine',
      proves: '整体核对：check 退出码 0',
      notProves: '整体核对没验证真实界面',
    },
  })
  const detail = {
    decision: {
      kind: 'confirm-acceptance',
      summary: '逐条跑过',
      evidence: ['test：全绿'],
      checks: [PASS_VIEW],
      overall,
      actions: {
        yes: { action: 'acceptProject' },
        no: { action: 'declineAcceptance', requiresReason: true },
      },
    },
  }

  const spec = pure.gateSpec(detail)
  assert.equal(spec.checks.length, 1)
  assert.equal(spec.overall.command, 'check')
  assert.equal(spec.overall.id, '整体核对')

  const text = textOf(pure.renderGate(detail, idleGate()))
  assert.match(text, /AC-1\s+通过/)
  assert.match(text, /证明了什么：命令 check 退出码 0/)
  assert.match(text, /整体核对\s+通过/)
  assert.match(text, /证明了什么：整体核对：check 退出码 0/)
  assert.match(text, /没证明什么：整体核对没验证真实界面/)
  assert.match(text, /确认，项目完成/)

  const stageTree = pure.renderAcceptance({
    state: 'pending-confirmation',
    summary: '逐条跑过',
    evidence: ['test：全绿'],
    checks: [PASS_VIEW],
    overall,
  })
  const stageText = textOf(stageTree)
  assert.match(stageText, /整体跑完了，结果在等你点头。/)
  assert.match(stageText, /最近一次收尾验收重跑的检查与当时声明/)
  assert.match(stageText, /AC-1\s+通过/)
  assert.match(stageText, /整体核对（项目级命令检查，不占 AC 编号）/)
  assert.match(stageText, /证明了什么：整体核对：check 退出码 0/)

  const stageBlocks = findAll(stageTree, (node) => node.type === pure.CollapsibleBlock)
  assert.equal(stageBlocks.length, 1, '收尾卡片正文进一个折叠体')
  assert.match(textOf(stageBlocks[0]), /摘要：逐条跑过/)
  assert.match(textOf(stageBlocks[0]), /test：全绿/)
  assert.match(textOf(stageBlocks[0]), /AC-1\s+通过/)
  assert.match(textOf(stageBlocks[0]), /整体核对（项目级命令检查，不占 AC 编号）/)
  assert.doesNotMatch(textOf(stageBlocks[0]), /整体跑完了，结果在等你点头。/, '状态行与标题留在折叠体外')
})

test('作废的旧结果：部分标需重验并说明，收尾进度写明旧结果已作废', () => {
  const partText = textOf(
    pure.renderParts([
      {
        ...aPart({
          attempt: 1,
          status: 'needs-user-verification',
          statusLabel: '按旧检查验过，需重验',
          checks: [JUDGED_VIEW],
        }),
        stale: true,
      },
    ]),
  )
  assert.match(partText, /按旧检查验过，需重验/)
  assert.match(partText, /旧待确认结果已经作废/)
  assert.match(partText, /不能再点头/)
  assert.match(partText, /重新派分并验收/)
  assert.match(partText, /请你看什么：打开面板看按钮文案/)

  const overall = overallResultView({
    command: 'check',
    ok: true,
    code: 0,
    snapshot: {
      kind: 'machine',
      proves: '整体核对：check 退出码 0',
      notProves: '整体核对没验证真实界面',
    },
  })
  const stageText = textOf(
    pure.renderAcceptance({
      state: 'needs-run',
      stale: true,
      summary: '跑过了',
      evidence: ['test：全绿'],
      checks: [PASS_VIEW],
      overall,
    }),
  )
  assert.match(stageText, /旧结果已经作废/)
  assert.match(stageText, /已作废的上一轮收尾验收重跑的检查与当时声明（仅作历史）/)
  assert.match(stageText, /整体核对（项目级命令检查，不占 AC 编号）（旧结果，已作废，仅作历史）/)
  assert.match(stageText, /证明了什么：命令 check 退出码 0/)
  assert.match(stageText, /证明了什么：整体核对：check 退出码 0/)
})

// ── 旧项目缺声明：标准区 / 计划卡 / 确认卡都不能冒充已声明或能点头 ──

const MISSING_CLAIM = [
  { key: 'proves', label: '证明了什么', text: '未声明证明范围（旧检查）', missing: true },
  { key: 'notProves', label: '没证明什么', text: '未声明证明范围（旧检查）', missing: true },
]

test('旧项目缺声明：标准区点出旧检查与补齐路径，更多操作说明暂无可批准项', () => {
  const criteria = [
    {
      id: 'AC-1',
      text: '能登录',
      check: '命令 check',
      covering: ['P1'],
      pendingApproval: false,
      claims: MISSING_CLAIM,
    },
  ]

  const text = textOf(pure.renderCriteria(criteria, [], null, false))
  assert.match(text, /证明了什么：未声明证明范围（旧检查）/)
  assert.match(text, /没证明什么：未声明证明范围（旧检查）/)
  assert.match(text, /这条还是旧检查，没写检查声明/)
  assert.match(text, /先补写「证明了什么 \/ 没证明什么 \/ 请你看什么」/)
  assert.match(text, /补全并批准之前不能验收，也不能收尾/)

  // 计划已批准、还缺声明：更多操作里没有可勾选的待批准项，但要把原因与下一步说清。
  const approve = pure.moreActions().filter((action) => action.action === 'approveCriteria')[0]
  const view = pure.moreConfirmView({
    spec: approve,
    detail: { criteria, project: { missingClaims: ['AC-1'] } },
    pending: pure.pendingCriteriaIds({ criteria }),
    picked: [],
    reason: '',
    busy: false,
    result: null,
    onToggle: noop,
    onReason: noop,
    onConfirm: noop,
    onCancel: noop,
  })
  const confirmText = textOf(view)
  assert.match(confirmText, /这些旧检查还缺声明，暂时没有能批准的：AC-1/)
  assert.match(confirmText, /先补写「证明了什么 \/ 没证明什么 \/ 请你看什么」/)
  assert.match(confirmText, /缺声明的条目不能被批准/)
})

test('旧项目缺声明：计划批准卡与确认卡照实说不能点头，不把旧材料说成已声明', () => {
  const plan = {
    decision: {
      kind: 'approve-plan',
      partsCount: 1,
      criteriaCount: 1,
      criteria: [{ id: 'AC-1', text: '能登录', check: '命令 check', claims: MISSING_CLAIM }],
      missingClaims: ['AC-1'],
      actions: {
        yes: { action: 'approvePlan' },
        no: { action: 'rejectPlan', requiresReason: true },
      },
    },
  }
  let spec = pure.gateSpec(plan)
  assert.deepEqual(spec.missingClaims, ['AC-1'])
  assert.match(spec.text, /其中这些标准还是旧检查、缺检查声明：AC-1/)
  assert.match(spec.text, /补写后用 \/manager approve 批准计划，计划会一次收下每条检查及其声明/)
  assert.match(textOf(pure.renderGate(plan, idleGate())), /这条还是旧检查，没写检查声明|缺检查声明/)

  const part = {
    kind: 'confirm-part',
    partId: 'P1',
    title: '做界面',
    summary: '检查全过，待你确认：AC-1',
    evidence: [],
    checks: [JUDGED_VIEW],
    missingClaims: ['AC-1'],
    actions: {
      yes: { action: 'confirmPart', partId: 'P1' },
      no: { action: 'declinePart', partId: 'P1', requiresReason: true },
    },
  }
  spec = pure.gateSpec({ decision: part })
  assert.match(spec.text, /有旧检查还缺声明（AC-1）/)
  assert.match(spec.text, /补齐前不能按旧材料确认/)
  let text = textOf(pure.renderGate({ decision: part }, idleGate()))
  assert.match(text, /请你看什么：打开面板看按钮文案/)
  assert.match(text, /这次确认依据的检查里，AC-1 还是旧检查、缺检查声明/)
  assert.match(text, /现在不能按旧材料确认/)

  const acceptance = {
    kind: 'confirm-acceptance',
    summary: '逐条跑过',
    evidence: ['test：全绿'],
    checks: [PASS_VIEW],
    missingClaims: ['AC-1'],
    actions: {
      yes: { action: 'acceptProject' },
      no: { action: 'declineAcceptance', requiresReason: true },
    },
  }
  spec = pure.gateSpec({ decision: acceptance })
  assert.match(spec.text, /这些标准还是缺声明的旧检查（AC-1）/)
  assert.match(spec.text, /再重新跑一遍收尾验收/)
  text = textOf(pure.renderGate({ decision: acceptance }, idleGate()))
  assert.match(text, /这次收尾确认依据的检查里，AC-1 还是旧检查、缺检查声明/)
  assert.match(text, /现在不能按旧结果确认/)
})

test('旧项目缺声明：多块活同时等确认时每个候选只带自己覆盖的缺声明', () => {
  const detail = {
    decision: {
      kind: 'confirm-part',
      candidates: [
        { partId: 'P1', title: '甲', summary: '甲好了', evidence: [], checks: [PASS_VIEW], missingClaims: ['AC-1'] },
        { partId: 'P2', title: '乙', summary: '乙好了', evidence: [], checks: [PASS_VIEW], missingClaims: [] },
      ],
      missingClaims: ['AC-1'],
      actions: {
        yes: { action: 'confirmPart' },
        no: { action: 'declinePart', requiresReason: true },
      },
    },
  }

  const spec = pure.gateSpec(detail)
  assert.deepEqual(
    spec.cards.map((card) => card.missingClaims),
    [['AC-1'], []],
  )
  const text = textOf(pure.renderGate(detail, idleGate()))
  assert.match(text, /有旧检查还缺声明（AC-1）/)
  assert.equal((text.match(/这块活覆盖的 AC-1 还是旧检查、缺检查声明/g) ?? []).length, 1)
  assert.doesNotMatch(text, /这块活覆盖的 P2/)
})
