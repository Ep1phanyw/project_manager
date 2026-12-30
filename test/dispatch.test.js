import { test } from 'node:test'
import assert from 'node:assert/strict'

import { formatStatus } from '../lib/format.js'
import { REPORT_SCHEMA, childRunner, readReport } from '../lib/host.js'
import { createProjectState } from '../lib/project-state.js'
import { memoryStore } from './memory-store.js'
import { checked } from './fixtures.js'
import { REVIEW } from './world.js'

const AT = '2026-11-23T06:00:00.000Z'

function approvedProject(runChild, { failing = false } = {}) {
  const store = memoryStore()
  const state = createProjectState({ runCommand: () => ({ code: failing ? 1 : 0, output: failing ? '断言失败' : 'ok' }),
    store,
    now: () => Date.parse(AT),
    runChild,
  })

  state.startProject({ name: 'demo', goal: '把登录流程做出来', acceptance: checked(['能登录']) })
  state.submitPlan({
    parts: [
      { title: '做登录页', files: ['src/login.js'], evidence: 'test', covers: ['AC-1'] },
      { title: '接后端', dependsOn: ['P1'], files: ['src/api.js'], evidence: 'test', covers: ['AC-1'] },
    ],
  })
  state.approvePlan({ by: 'user' })

  return { store, state }
}

const GOOD_REPORT = {
  status: 'done',
  summary: '登录页做完了',
  evidence: ['test：node --test 全绿（12 条）'],
  review: REVIEW,
}

test('合规的回报会被记进这个部分', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: { ...GOOD_REPORT, sessionId: 'sess-1' },
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, true)
  assert.equal(result.part.id, 'P1')
  assert.equal(result.attempt, 1)
  assert.equal(result.report.status, 'done')

  const { project } = state.status()
  assert.equal(project.partStatus.P1, 'done')
})

test('派分时把这一部分的任务描述交给子对话', async () => {
  let seen = null
  const { state } = approvedProject(async (task) => {
    seen = task
    return { ok: true, report: GOOD_REPORT }
  })

  await state.dispatchNext()

  assert.equal(seen.part.id, 'P1')
  assert.equal(seen.part.title, '做登录页')
  assert.deepEqual(seen.part.files, ['src/login.js'])
  assert.equal(seen.part.evidence, 'test')
  assert.equal(seen.attempt, 1)
  assert.match(seen.prompt, /做登录页/)
  assert.match(seen.prompt, /src\/login\.js/)
  assert.match(seen.prompt, /能登录/)
  // DSH 0.4：回报是最终助手文本里的 JSON 报告，不再靠 outputSchema / structured。
  assert.match(seen.prompt, /最后一条助手消息/)
  assert.match(seen.prompt, /合法的 JSON 对象/)
  assert.doesNotMatch(seen.prompt, /按结构化结果回报/)
})

test('子对话报告解析：0.4 的最终文本 JSON、代码块、夹着说明与旧版 structured 都认', () => {
  const output = (text) => ({ stopReason: 'completed', output: [{ type: 'text', text }] })
  const report = { ...GOOD_REPORT }

  // 0.4：SubagentResult.output 是 ContentBlock[]，报告是最终助手文本。
  assert.deepEqual(readReport(output(JSON.stringify(report))), report)
  // 代码块 + 前后说明
  assert.deepEqual(
    readReport(
      output(['先做完了，报告如下：', '```json', JSON.stringify(report, null, 2), '```', '结束。'].join('\n')),
    ),
    report,
  )
  // 直接夹在说明文字中间（没有代码块）
  assert.deepEqual(readReport(output(`报告：${JSON.stringify(report)} 以上。`)), report)
  // 旧版：structured 对象仍然认
  assert.deepEqual(readReport({ structured: report, stopReason: 'completed' }), report)
  // 非 completed 的 stopReason：不读 output，算没回报（0.4 的 output 可能是残缺的）
  assert.equal(
    readReport({ stopReason: 'error', output: [{ type: 'text', text: JSON.stringify(report) }] }),
    null,
  )
  assert.equal(
    readReport({ stopReason: 'max-tokens', output: [{ type: 'text', text: JSON.stringify(report) }] }),
    null,
  )
  // 没有报告 JSON
  assert.equal(readReport(output('做完了，都挺好')), null)
  // 报告内容合不合规不在这里判：交给 checkReport
  assert.deepEqual(readReport(output('{"status":"差不多完成了"}')), { status: '差不多完成了' })
})

test('childRunner 按 0.4 的契约起子对话：不传 outputSchema，读最终文本里的 JSON 报告', async () => {
  let spec = null
  let disposed = false
  const ctx = {
    get: (name) =>
      name === 'subagents'
        ? {
            startActivation: async (input) => {
              spec = input
              return {
                childId: 'child-1',
                result: Promise.resolve({
                  stopReason: 'completed',
                  output: [
                    {
                      type: 'text',
                      text: `报告如下：\n\`\`\`json\n${JSON.stringify(GOOD_REPORT)}\n\`\`\``,
                    },
                  ],
                }),
                dispose: async () => {
                  disposed = true
                },
              }
            },
          }
        : undefined,
  }

  const run = childRunner(ctx, { id: 'parent' }, 'D:\\work')
  const outcome = await run({ part: { id: 'P1' }, prompt: '做登录页', signal: undefined })

  assert.equal(outcome.ok, true, outcome.problem)
  assert.equal(outcome.report.status, 'done')
  assert.equal(outcome.sessionId, 'child-1')
  assert.equal('outputSchema' in spec, false, '0.4 起不再传 outputSchema')
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.label, 'project_manager P1')
  assert.deepEqual(spec.prompt, [{ type: 'text', text: '做登录页' }])
  assert.equal(spec.cwd, 'D:\\work')
  assert.equal(spec.delivery, 'parent')
  assert.equal(disposed, true, '结束后要释放激活')
})

test('子对话自己失败时记为可重试，项目不崩', async () => {
  const { state } = approvedProject(async () => ({
    ok: false,
    problem: '子对话报错：模型超时',
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.equal(result.retryable, true)
  assert.match(result.problem, /超时/)

  const { project } = state.status()
  assert.equal(project.partStatus.P1, 'failed')
})

test('子对话抛异常也被兜住，不会把状态机打挂', async () => {
  const { state } = approvedProject(async () => {
    throw new Error('炸了')
  })

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.equal(result.retryable, true)
})

test('回报缺证据时被拒，并记下不合规', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: { status: 'done', summary: '做完了', evidence: [] },
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.match(result.problem, /证据/)

  const { project } = state.status()
  assert.equal(project.partStatus.P1, 'invalid')
})

test('回报状态值非法时被拒', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: { status: '差不多完成了', summary: '好了', evidence: ['x'] },
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.match(result.problem, /状态/)
})

test('回报缺摘要时被拒', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: { status: 'done', summary: '  ', evidence: ['x'] },
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.match(result.problem, /摘要/)
})

test('判为阻塞却没有理由时被拒', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: { status: 'blocked', summary: '卡住了', evidence: ['command：试过一次'] },
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.match(result.problem, /阻塞/)
})

test('报完成却没有这个类型要求的证据时被拒', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: { status: 'done', summary: '做完了', evidence: ['我看了一下，挺好的'] },
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.match(result.problem, /test/)
  assert.equal(state.status().project.partStatus.P1, 'invalid')
})

test('待用户确认是合法回报，不算完成', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: {
      status: 'needs-user-verification',
      summary: '界面改好了，请看一眼',
      evidence: ['artifact：/tmp/login.png'],
    },
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, true)
  assert.equal(result.report.status, 'needs-user-verification')

  const { project } = state.status()
  assert.equal(project.partStatus.P1, 'needs-user-verification')
})

test('记录会落盘，换个实例仍能读回状态与轮次', async () => {
  const store = memoryStore()
  const first = createProjectState({ runCommand: () => ({ code: 0, output: 'ok' }), store, now: () => Date.parse(AT), runChild: async () => ({ ok: true, report: GOOD_REPORT }) })
  first.startProject({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) })
  first.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })
  first.approvePlan({ by: 'user' })
  await first.dispatchNext()

  const reopened = createProjectState({ runCommand: () => ({ code: 0, output: 'ok' }), store })
  const { project } = reopened.status()

  assert.equal(project.partStatus.P1, 'done')
  assert.equal(project.records.length, 1)
  assert.equal(project.records[0].attempt, 1)
  assert.equal(project.records[0].sessionId, '')
})

test('子对话失败后可以重试，轮次递增且历史不丢', async () => {
  const replies = [{ ok: false, problem: '模型超时' }, { ok: true, report: GOOD_REPORT }]
  const { state } = approvedProject(async () => replies.shift())

  await state.dispatchNext()
  const second = await state.dispatchNext()

  assert.equal(second.attempt, 2)

  const { project } = state.status()
  assert.equal(project.records.length, 2)
  assert.equal(project.records[0].status, 'failed')
  assert.equal(project.records[1].status, 'done')
})

test('未批准时派分被挡住，子对话根本不会被起', async () => {
  let called = false
  const store = memoryStore()
  const state = createProjectState({ runCommand: () => ({ code: 0, output: 'ok' }),
    store,
    now: () => Date.parse(AT),
    runChild: async () => {
      called = true
      return { ok: true, report: GOOD_REPORT }
    },
  })
  state.startProject({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) })
  state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.match(result.problem, /尚未批准/)
  assert.equal(called, false)
})

test('没配子对话执行器时明确报错，而不是假装派了', async () => {
  const store = memoryStore()
  const state = createProjectState({ runCommand: () => ({ code: 0, output: 'ok' }), store, now: () => Date.parse(AT) })
  state.startProject({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) })
  state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })
  state.approvePlan({ by: 'user' })

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.match(result.problem, /子对话/)
})

test('第一个部分验收通过后，下一次派分轮到它后面的部分', async () => {
  const { state } = approvedProject(async () => ({ ok: true, report: GOOD_REPORT }))

  const first = await state.dispatchNext()
  state.verifyPart({ part: 'P1', reason: 'AC-1 由测试覆盖' })
  const second = await state.dispatchNext()

  assert.equal(first.part.id, 'P1')
  assert.equal(second.part.id, 'P2')
})

test('部分报了阻塞时停下，不会反复重跑同一个部分', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: {
      status: 'blocked',
      summary: '缺接口文档',
      evidence: ['command：ls docs（空）'],
      blockedCondition: 'missing-user-input',
      blockedReason: '需要用户提供接口文档',
    },
  }))

  assert.equal((await state.dispatchNext()).ok, true)

  const again = await state.dispatchNext()

  assert.equal(again.ok, false)
  assert.match(again.problem, /阻塞/)
})

test('子对话的任务描述里会点出既有约定文件', async () => {
  let seen = null
  const store = memoryStore()
  const state = createProjectState({ runCommand: () => ({ code: 0, output: 'ok' }),
    store,
    now: () => Date.parse(AT),
    runChild: async (task) => {
      seen = task
      return { ok: true, report: GOOD_REPORT }
    },
    contextFiles: () => ['README.md', 'GLOSSARY.md'],
  })
  state.startProject({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) })
  state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })
  state.approvePlan({ by: 'user' })

  await state.dispatchNext()

  assert.match(seen.prompt, /开工前先读这些文件/)
  assert.match(seen.prompt, /README\.md/)
  assert.match(seen.prompt, /GLOSSARY\.md/)
})

test('没有既有约定时不加那一段', async () => {
  let seen = null
  const { state } = approvedProject(async (task) => {
    seen = task
    return { ok: true, report: GOOD_REPORT }
  })

  await state.dispatchNext()

  assert.doesNotMatch(seen.prompt, /开工前先读这些文件/)
})

test('状态文本里能看到每个部分最近一次的结果', async () => {
  const { state } = approvedProject(async () => ({ ok: true, report: GOOD_REPORT }))
  await state.dispatchNext()

  const text = formatStatus(state.status().project)

  assert.match(text, /P1/)
  assert.match(text, /做完了|完成/)
  assert.match(text, /P2/)
})

// ── 子对话的三段审查（架构 / 标准 / 规格）──────────────────

test('回报契约里写明三段审查：三轴都在，但不是每种状态都必填', () => {
  const review = REPORT_SCHEMA.properties.review

  assert.equal(review.type, 'object')
  assert.deepEqual(Object.keys(review.properties), ['architecture', 'standards', 'spec'])
  assert.deepEqual(review.required, ['architecture', 'standards', 'spec'])

  // 只有报完成才必填：待确认 / 阻塞的回报可以不带 —— 这条规则由 checkReport 执行。
  assert.ok(!REPORT_SCHEMA.required.includes('review'))
})

test('报完成却没交三段审查：判回报不合规、可重试', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: { status: 'done', summary: '做完了', evidence: ['test：全绿'] },
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.equal(result.retryable, true)
  assert.match(result.problem, /审查/)
  assert.equal(state.status().project.partStatus.P1, 'invalid')
})

test('三段齐全，但有一条没写文件位置：同样不合规', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: {
      ...GOOD_REPORT,
      review: { ...REVIEW, spec: ['缺了 AC-1 那一条'] },
    },
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.match(result.problem, /文件位置/)
  assert.equal(state.status().project.partStatus.P1, 'invalid')
})

test('缺一轴也算不合规：三段一个都不能少', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: {
      ...GOOD_REPORT,
      review: { architecture: REVIEW.architecture, standards: REVIEW.standards },
    },
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.match(result.problem, /规格/)
  assert.equal(state.status().project.partStatus.P1, 'invalid')
})

test('报完成却缺「接口：」草案：判回报不合规、可重试', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: {
      ...GOOD_REPORT,
      review: {
        ...REVIEW,
        architecture: ['接口变化：没变 —— 没有动模块边界（lib/project-state.js:1551）'],
      },
    },
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.equal(result.retryable, true)
  assert.match(result.problem, /接口先讲清/)
  assert.match(result.problem, /接口：/)
  assert.equal(state.status().project.partStatus.P1, 'invalid')
})

test('报完成却缺「接口变化：」回答：同样不合规、可重试', async () => {
  const { state } = approvedProject(async () => ({
    ok: true,
    report: {
      ...GOOD_REPORT,
      review: {
        ...REVIEW,
        architecture: ['接口：dispatchNext 经 runChild 派分，入参 part，返回报告（lib/project-state.js:1551）'],
      },
    },
  }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, false)
  assert.equal(result.retryable, true)
  assert.match(result.problem, /接口变化：/)
  assert.equal(state.status().project.partStatus.P1, 'invalid')
})

test('三段齐全且都带位置：收下，并落进 parts.md 的「### 审查」', async () => {
  const { store, state } = approvedProject(async () => ({ ok: true, report: GOOD_REPORT }))

  const result = await state.dispatchNext()

  assert.equal(result.ok, true, result.problem)

  // 落盘格式：按轴前缀、缩进写，子对话的文本伪造不出结构行。
  const raw = store.read('demo').parts
  assert.match(raw, /### 审查/)
  assert.match(raw, /  - 架构：/)
  assert.match(raw, /  - 标准：/)
  assert.match(raw, /  - 规格：/)

  // 读回来也还在：状态与展示面取的就是这一份。
  const latest = state.status().project.records.at(-1)
  assert.deepEqual(latest.review, REVIEW)
})

test('状态文本显示最近一条记录的三段审查', async () => {
  const { state } = approvedProject(async () => ({ ok: true, report: GOOD_REPORT }))
  await state.dispatchNext()

  const text = formatStatus(state.status().project)

  assert.match(text, /审查（最近一次/)
  assert.match(text, /架构：/)
  assert.match(text, /标准：/)
  assert.match(text, /规格：/)
})

test('派分提示词带四段：架构扫描、两轴自审、坏味道清单与固定点', async () => {
  let seen = null
  const { state } = approvedProject(async (task) => {
    seen = task
    return { ok: true, report: GOOD_REPORT }
  })

  await state.dispatchNext()

  assert.match(seen.prompt, /开工前先做架构扫描/)
  assert.match(seen.prompt, /deletion test/)
  assert.match(seen.prompt, /文件集之外的加深机会只写进回报的「架构」轴/)
  assert.match(seen.prompt, /收工前做两轴自审/)
  assert.match(seen.prompt, /坏味道清单（12 条/)
  assert.match(seen.prompt, /规格轴：对照部分标题/)
  assert.match(seen.prompt, /固定点（对照自己改动用）/)
  assert.match(seen.prompt, /git diff/)
})

test('派分提示词要求开工前写接口草案、收工时回答接口变化', async () => {
  let seen = null
  const { state } = approvedProject(async (task) => {
    seen = task
    return { ok: true, report: GOOD_REPORT }
  })

  await state.dispatchNext()

  assert.match(seen.prompt, /接口先讲清/)
  assert.match(seen.prompt, /以「接口：」开头的条目/)
  assert.match(seen.prompt, /谁在调、入参、返回、错误、顺序约束/)
  assert.match(seen.prompt, /以「接口变化：」开头的条目/)
  assert.match(seen.prompt, /接口变深了、变浅了还是没变/)
  assert.match(seen.prompt, /缺一条这次「完成」就判回报不合规/)
})

test('固定点写的是派分前的 HEAD 与已脏文件；拿不到就如实说', async () => {
  const prompts = []
  const build = (extra = {}) => {
    const store = memoryStore()
    const state = createProjectState({
      store,
      now: () => Date.parse(AT),
      runCommand: () => ({ code: 0, output: 'ok' }),
      runChild: async (task) => {
        prompts.push(task.prompt)
        return { ok: true, report: GOOD_REPORT }
      },
      ...extra,
    })
    state.startProject({ name: 'demo', goal: '做点事', acceptance: checked(['一条']) })
    state.submitPlan({ parts: [{ title: '甲', files: ['a.js'], evidence: 'test', covers: ['AC-1'] }] })
    state.approvePlan({ by: 'user' })
    return state
  }

  await build({ headCommit: () => 'abcdef1234567890', dirtyPaths: () => ['b.test.js'] }).dispatchNext()
  assert.match(prompts[0], /abcdef1234567890/)
  assert.match(prompts[0], /派分前已经脏了的文件：b\.test\.js/)

  await build().dispatchNext()
  assert.match(prompts[1], /（拿不到：不是 git 仓库，或 git 跑不起来）/)
  assert.match(prompts[1], /派分前已经脏了的文件：（无）/)
})

test('重试轮把上一轮的审查带进提示词', async () => {
  const prompts = []
  const { state } = approvedProject(
    async (task) => {
      prompts.push(task.prompt)
      return { ok: true, report: GOOD_REPORT }
    },
    { failing: true },
  )

  await state.dispatchNext()
  state.verifyPart({ part: 'P1' })
  await state.dispatchNext()

  assert.doesNotMatch(prompts[0], /上一轮你交的审查/)
  assert.match(prompts[1], /上一轮这里没过/)
  assert.match(prompts[1], /上一轮你交的审查（这一轮别把发现丢了）/)
  assert.match(prompts[1], /架构：/)
})
