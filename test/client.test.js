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

// 假 React：只跑工厂函数与组件函数，不渲染 DOM。createElement 造一棵能遍历的树，
// 好让「更多操作」区与「自检」抽屉的**初始渲染**也能被断言（交互仍只能由用户在界面上点）。
const react = {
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

captured.definition.factory(function require(name) {
  if (name === 'react') return react
  throw new Error(`测试没有提供模块：${name}`)
})

const plugin = captured.definition.factory(function require(name) {
  if (name === 'react') return react
  throw new Error(`测试没有提供模块：${name}`)
})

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

test('顶部那一条：标题与说明在左，工作区、自检、刷新在右（布局照旧）', () => {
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
  for (const label of ['项目面板', '工作区', '自检', '刷新']) {
    assert.ok(text.includes(label), label)
  }

  // 左标题、右按钮：控制区只放工作区、自检、刷新，标题不在里面。
  const controls = findAll(head, (node) => node.props && node.props.className === 'pp-controls')
  assert.equal(controls.length, 1, '工作区 / 自检 / 刷新在同一个控制区里')
  const controlsText = textOf(controls[0])
  for (const label of ['工作区', '自检', '刷新']) {
    assert.ok(controlsText.includes(label), label)
  }
  assert.doesNotMatch(controlsText, /项目面板/)

  assert.equal(
    findAll(head, (node) => node.props && node.props.className === 'pp-head-row').length,
    0,
    '上一版把按钮全挪到左边的那排；布局已经恢复，不该再有',
  )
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

test('顶部固定：页面分成「标题条 + 自己的滚动区」，不是整页一起滚', () => {
  assert.match(pure.pageCss, /\.pp-page\{[^}]*display:flex/)
  assert.match(pure.pageCss, /\.pp-page\{[^}]*flex-direction:column/)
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
})
