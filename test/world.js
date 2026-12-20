/**
 * 测试世界：造一个「走到某一步的项目」只在这里写一次。
 *
 * 现状是四十几个测试文件各自搭小世界：同样的 runCommand 假件、同样的
 * 「startProject → submitPlan → approvePlan」三段式、同样的手写 parts.md。
 * 这个文件是它们的共同底稿；新测试直接用，老测试按需迁移，不一次性重写。
 *
 * 约定：默认件都「能过」—— 命令返回 0、子对话回报完成、验收标准是命令检查。
 * 想测失败路径就显式覆盖：`failing: ['check-a']`、`report: REPORTS.pending`、
 * 或自己给 `runChild`。
 */

import { createProjectState } from '../lib/project-state.js'
import { checkFingerprint, parseAcceptance } from '../lib/documents.js'
import { memoryStore } from './memory-store.js'

export const AT = '2026-11-23T06:00:00.000Z'

/**
 * 可手动拨的时钟：让「改声明并重批」与「重新验收 / 重跑收尾」落在不同时间。
 * 默认的固定时钟会把两件事压在同一毫秒，没法区分「旧结果」与「重批之后的新结果」。
 */
export function manualClock(start = AT) {
  const box = { at: start }
  box.now = () => Date.parse(box.at)
  box.tick = (next) => {
    box.at = next ?? new Date(Date.parse(box.at) + 60_000).toISOString()
    return box.at
  }
  return box
}

/**
 * 报「完成」时必须附带的三段审查（架构 / 标准 / 规格），每条带文件位置；
 * 架构轴还要各有一条以「接口：」「接口变化：」开头的条目（接口先讲清）。
 *
 * 它只是测试用的样板：协议要求每条都有文件路径或「文件:行」，所以这里也照规矩写。
 * 想测不合规的回报，就显式覆盖 review：`{ ...REPORTS.done, review: {} }`。
 */
export const REVIEW = {
  architecture: [
    '接口：本部分没有新增对外调用形状，仍由既有入口进入；入参 / 返回 / 错误照旧（lib/project-state.js:1551）',
    '接口变化：没变 —— 没有动模块边界，也没有换调用顺序（lib/project-state.js:1551）',
    '本部分的文件集没有需要加深的边界；文件集之外的机会没动手（lib/project-state.js）',
  ],
  standards: ['照仓库既有约定写；没有命中坏味道清单（CONTRIBUTING.md）'],
  spec: ['对照部分标题与覆盖的验收标准，缺的补上、没有多做（test/world.js）'],
}

/** 子对话的三种常见回报。 */
export const REPORTS = {
  done: { status: 'done', summary: '做完了', evidence: ['test：全绿'], review: REVIEW },
  pending: { status: 'needs-user-verification', summary: '看眼界面', evidence: ['docs/a.png'] },
  blocked: {
    status: 'blocked',
    summary: '卡住了',
    evidence: ['command：打不开'],
    blockedReason: '缺一个接口密钥',
    blockedCondition: 'missing-user-input',
  },
}

/** 一条命令检查的验收标准：默认能过。 */
export const ACCEPTANCE = [
  {
    text: '能看见',
    check: {
      kind: 'command',
      command: 'check',
      expectExit: 0,
      allowEmptyOutput: true,
      proves: '命令 check 的退出码是 0（本次假执行器固定通过）',
      notProves: '没有覆盖命令 check 之外的其它行为',
    },
  },
]

export const ONE_PART = [{ title: '甲', files: ['src/甲.js'], evidence: 'test', covers: ['AC-1'] }]
export const TWO_PARTS = [
  { title: '甲', files: ['demo/1.js'], evidence: 'test', covers: ['AC-1'] },
  { title: '乙', files: ['demo/2.js'], evidence: 'test', covers: ['AC-1'] },
]

/**
 * 一个干净的状态机：默认全过。
 * @param {object} [options]
 * @param {object} [options.store] 默认内存存储
 * @param {object} [options.report] 默认回报「完成」
 * @param {string[]} [options.failing] 这些命令返回退出码 1
 * @param {Function} [options.runChild] 完全接管子对话（挂住、抛错、自定义回报）
 */
export function world({
  store = memoryStore(),
  report = REPORTS.done,
  failing = [],
  now = () => Date.parse(AT),
  processId = undefined,
  strayCheck = null,
  runChild = null,
  runCommand = null,
  runVerify = null,
  ...rest
} = {}) {
  const commandRunner =
    runCommand ?? ((command) => ({ code: failing.includes(command) ? 1 : 0, output: command }))
  // 整体核对走同一条假命令通道，但收尾验收看的是 `ok`：这里按退出码补上。
  const verifyRunner =
    runVerify ??
    ((command) => {
      const result = commandRunner(command)
      return { ...result, ok: result.code === 0 }
    })

  const state = createProjectState({
    store,
    now,
    processId,
    strayCheck,
    runCommand: commandRunner,
    // 项目级整体核对与逐条检查走同一条受控通道：默认就是上面那个假命令。
    runVerify: verifyRunner,
    runChild: runChild ?? (async () => ({ ok: true, report })),
    // 其余注入原样转发：想测写日志、读文件、快照的用例照旧能注入。
    ...rest,
  })

  return { store, state }
}

/** 只建了项目、还没提交计划：验「计划本身哪里会被拒」的用例从这儿起。 */
export function started({
  name = 'demo',
  goal = '做点事',
  acceptance = ACCEPTANCE,
  verify = undefined,
  ...options
} = {}) {
  const built = world(options)
  const result = built.state.startProject({ name, goal, acceptance, ...(verify ? { verify } : {}) })
  if (!result.ok) throw new Error(`world: 建项目失败：${result.problem}`)
  return built
}

/** 已提交计划、还没批准：停在「待批准」。 */
export function planned({ name = 'demo', goal = '做点事', acceptance = ACCEPTANCE, parts = ONE_PART, verify = undefined, ...options } = {}) {
  const built = started({ name, goal, acceptance, verify, ...options })
  const result = built.state.submitPlan({ parts })
  if (!result.ok) throw new Error(`world: 提交计划失败：${result.problem}`)
  return built
}

/** 已批准、可以派分：大多数行为测试的起点。 */
export function approved(options = {}) {
  const built = planned(options)
  const result = built.state.approvePlan({ by: 'user' })
  if (!result.ok) throw new Error(`world: 批准失败：${result.problem}`)
  return built
}

/** 两个部分、已批准：并发与多候选场景用。 */
export function twoParts(options = {}) {
  return approved({ parts: TWO_PARTS, ...options })
}

/**
 * 手写一份 parts.md —— 模拟「另一个进程留下的记录」或「已经被改坏的记录」。
 * 格式归 records.js 管，这里只造最常见的几种。
 */
export function writeRecords(store, entries, slug = 'demo') {
  const lines = ['# 部分记录', '']
  for (const entry of entries) {
    lines.push(`## [${entry.partId}] 第 ${entry.attempt ?? 1} 次 · ${AT}`, '')
    lines.push(`- 状态：${entry.status}`)
    if (entry.instance) lines.push(`- 实例：${entry.instance}`)
    lines.push('')
    if (entry.summary) lines.push('### 摘要', '', `  ${entry.summary}`, '')
    if (entry.evidence) {
      lines.push('### 证据', '')
      for (const item of entry.evidence) lines.push(`  - ${item}`)
      lines.push('')
    }
  }
  store.write(slug, { parts: lines.join('\n') })
  return store.read(slug).parts
}

/** 等到条件成立，最多等一会儿（默认约 1 秒）。 */
export async function until(check, label = '条件') {
  for (let index = 0; index < 200; index += 1) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`等不到：${label}`)
}

/** 写盘会失败的存储：`arm()` 之后第 failOn 次写入抛错。 */
export function failingStore({ failOn = 2 } = {}) {
  const base = memoryStore()
  let armed = false
  let writes = 0

  return {
    arm() {
      armed = true
      writes = 0
    },
    store: {
      ...base,
      write: (slug, documents) => {
        if (armed) {
          writes += 1
          if (writes === failOn) throw new Error('磁盘满了')
        }
        return base.write(slug, documents)
      },
    },
  }
}

/** 记下每次写入的文档集合（顺序即 store 收到的顺序）。 */
export function recordingStore() {
  const base = memoryStore()
  const writes = []

  return {
    writes,
    take: () => writes.splice(0).map((item) => item.join(',')),
    store: {
      ...base,
      write: (slug, documents) => {
        writes.push(Object.keys(documents))
        return base.write(slug, documents)
      },
    },
  }
}

/** 去掉验收标准里的检查声明行：把一份新文件改回「0.8.1 的旧检查」。 */
export function stripClaimLines(text) {
  return text.replace(/^- (证明了什么|没证明什么|请你看什么)：.*\r?\n/gm, '')
}

/** 去掉记录里保存的声明快照行：把新记录改回 0.8.1 的旧证据（读成「旧记录未保存检查声明」）。 */
export function stripSnapshotLines(text) {
  return text.replace(/^[ \t]+\[声明\][^\r\n]*(?:\r?\n|$)/gm, '')
}

/** 把 project.md 里的 `## 标准` 整段去掉：老项目没有这一节，过去按「全部已批准」读。 */
export function stripStandardSection(projectText) {
  return projectText.replace(/\n## 标准\n\n(?:- .*\r?\n?)+/g, '\n')
}

/**
 * 把盘上已批准的新项目改回「格式：2 的旧项目」：
 * - 验收标准去掉所有检查声明；`## 标准` 的指纹按去掉声明后的检查重算（旧批准仍匹配），
 *   只留下旧批准时间、清掉「变过」时间；
 * - `standard: false` 时整段 `## 标准` 都不写（老项目按「全部已批准」读的那种）；
 * - 有整体核对时去掉两项声明与整条「整体核对批准」记录；`overall: false` 时整段删掉。
 *
 * 不迁移、不改 `格式：2`、验收指纹与部分记录原样保留 —— 这正是升级插件后的旧项目。
 */
export function asLegacyProject(store, slug = 'demo', { standard = true, overall = true } = {}) {
  const raw = store.read(slug)
  const acceptance = stripClaimLines(raw.acceptance)
  const items = parseAcceptance(acceptance)

  let project = raw.project
  if (standard) {
    project = project.replace(/(## 标准\n\n)((?:- .*\r?\n?)+)/, (whole, head, body) => {
      const lines = body
        .trim()
        .split(/\r?\n/)
        .map((line) => {
          const match = /^- (AC-\d+) (\S+) (\S+) (\S+)$/.exec(line.trim())
          if (!match) return line
          const item = items.find((candidate) => candidate.id === match[1])
          if (!item) return line
          return `- ${item.id} ${checkFingerprint(item.check)} ${match[3]} -`
        })
      return head + lines.join('\n') + '\n'
    })
  } else {
    project = stripStandardSection(project)
  }

  if (overall) {
    project = project
      .replace(/^整体核对批准：.*\r?\n/m, '')
      .replace(/^证明了什么：.*\r?\n/m, '')
      .replace(/^没证明什么：.*\r?\n/m, '')
  } else {
    project = project.replace(/\n## 核对\n\n(?:.+\r?\n?)+?(?=\n## |\n*$)/, '\n')
  }

  store.write(slug, { acceptance, project })
  return store.read(slug)
}
