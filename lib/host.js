/**
 * 宿主半的平台适配器：跟 DSH 打交道的那一层，全在这里。
 *
 * `index.js` 只留注册命令与工具、以及接线；工具的 schema 与回话在 `lib/tool-defs.js`。
 * 凡是需要 `ctx`、需要读写工作区、需要起子进程或子对话的，都落在这个文件里。
 * 这样 index 读起来是接线，不是实现。
 */

import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'

import { canDispatch, describeCapabilities, detectCapabilities, subagentsOf } from './capabilities.js'
import { detectDshVersion, detectExpectedRange, formatDoctorReport } from './doctor.js'
import { runCommandCapture } from './exec.js'
import { BLOCK_CONDITION_VALUES, REPORT_STATUSES } from './report-rules.js'
import {
  PANEL_PREFIX,
  createAwaitingApi,
  createDiagApi,
  createDoctorApi,
  createGateHandler,
  createPanelApi,
  registerPanelRoutesOn,
} from './panel-routes.js'
import { createProjectReader } from './project-reader.js'
import { createFsStore } from './store.js'
import {
  FLOW,
  STANDALONE,
  byLastModified,
  continueBrief,
  flowBrief,
  flowSkillRegistrations,
  mapPicker,
  skillRegistrations,
  standaloneSkillRegistrations,
} from './skills.js'
import { checkName, slugOf, trimmedText } from './text.js'
import { TOOL_ACCEPT, TOOL_FLOW_SKILL, TOOL_PLAN, TOOL_RUN } from './tool-defs.js'
import { surveyWorkspace } from './workspace.js'

/**
 * 子对话必须按这个形状回报，所以回报不靠解析自由文本。
 * 它同时是 `subagents.startActivation` 的 outputSchema 与技能的约定。
 */
export const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    status: {
      type: 'string',
      enum: REPORT_STATUSES,
      description: '这一部分的结果',
    },
    summary: { type: 'string', description: '一两句话说明做了什么、结果如何' },
    evidence: {
      type: 'array',
      items: { type: 'string' },
      description:
        '可复现的证据。每条以证据类型开头，例如「test：node --test 全绿」「command：ls 输出」；报完成时至少要有一条是这部分要求的类型',
    },
    // 三段审查：报「完成」时必填。它是质量记录，不是证据 —— 不参与验收判定。
    review: {
      type: 'object',
      properties: {
        architecture: {
          type: 'array',
          items: { type: 'string' },
          description:
            '架构：本部分文件集里的加深机会、文件集之外只记录不动手的机会。逐条写，每条带文件路径或「文件:行」',
        },
        standards: {
          type: 'array',
          items: { type: 'string' },
          description:
            '标准：违反仓库约定、或命中坏味道清单的地方。逐条写，每条带文件路径或「文件:行」',
        },
        spec: {
          type: 'array',
          items: { type: 'string' },
          description:
            '规格：对照部分标题与覆盖的验收标准，缺了什么、多做了什么。逐条写，每条带文件路径或「文件:行」',
        },
      },
      required: ['architecture', 'standards', 'spec'],
      additionalProperties: false,
      description:
        '三段审查（架构 / 标准 / 规格）。status 为 done 时必填，三段都要有、每条都要带文件位置；不涉及代码的轴写一句「无」也要带文件位置。它是质量记录，不是证据，不影响验收判定',
    },
    blockedReason: { type: 'string', description: '仅当 status 为 blocked 时必填：需要用户提供什么' },
    blockedCondition: {
      type: 'string',
      enum: [...BLOCK_CONDITION_VALUES],
      description:
        '仅当 status 为 blocked 时必填：阻塞属于哪一种情形。repeated-failure 由插件自己数，不要自己声称',
    },
  },
  required: ['status', 'summary', 'evidence'],
  additionalProperties: false,
}

/**
 * 会话武装：插件只认 `/manager`。
 *
 * 状态只记在插件进程内、按会话 id 记，不落盘 —— DSH 重启或换一个会话，都要重新跑一次
 * `/manager`。这是「每个会话都从一次显式授权开始」的代价，也是它的意义。
 * 判定落在工具注册的执行入口（`lib/tool-defs.js`）与 `/manager` 的命令入口
 * （`lib/command.js`）；状态机不感知武装，面板路由也不经过这里 —— 面板是用户主动打开的界面。
 */
export function createSessionArming() {
  const armed = new Map()

  // 没有会话 id 就不算一个可被授权的会话：宁可拒绝，也不要凭空放行。
  const keyOf = (agent) => {
    const id = agent?.id
    if (id === undefined || id === null) return null
    const text = String(id).trim()
    return text === '' ? null : text
  }

  return {
    /** 武装这个会话，返回武装时间；重复武装不改第一次的时间（武装是永久的）。 */
    arm(agent) {
      const key = keyOf(agent)
      if (key === null) return null
      if (!armed.has(key)) armed.set(key, new Date().toISOString())
      return armed.get(key)
    },
    isArmed(agent) {
      const key = keyOf(agent)
      return key !== null && armed.has(key)
    },
    armedAt(agent) {
      const key = keyOf(agent)
      return key === null ? null : (armed.get(key) ?? null)
    },
  }
}

/**
 * 当前工作区里已经有的项目名：未武装的拒绝文案要用它告诉用户「跑哪个命令」。
 *
 * 读不动（工作区拿不到、目录不存在）就返回空清单 —— 拒绝文案不该因为读目录失败而变成异常。
 */
export async function workspaceProjects(ctxRef, agent) {
  try {
    const workspace = await ctxRef.workingDirectory.ensure(agent)
    if (typeof workspace !== 'string' || workspace === '') return []
    return createFsStore(join(workspace, '.scratch')).listProjects()
  } catch {
    return []
  }
}

/** doctor 报告里的武装状态一行：它是「工具为什么能调 / 为什么被拒」的答案，不属于技能面。 */
export function describeArming(arming, agent) {
  if (typeof arming?.isArmed !== 'function') return '会话武装：这个构建没接入武装判定'
  if (!arming.isArmed(agent)) {
    return '会话武装：本会话未武装 —— 先在本会话运行 /manager；在那之前 manager_* 工具一律被拒。'
  }
  const at = typeof arming.armedAt === 'function' ? arming.armedAt(agent) : null
  return `会话武装：本会话已武装${at ? `（${at}）` : ''}。`
}

/**
 * 起一个独立上下文的子对话去做一个部分。
 *
 * provider `spawn` 不继承父会话的上下文 —— 这正是「子对话只看得到这一部分」
 * 的实现方式。结果靠 outputSchema 校验过的结构化对象拿回来，不解析自由文本。
 */
export function childRunner(ctx, parent, workspace) {
  return async ({ part, prompt, signal }) => {
    if (!parent) return { ok: false, problem: '没有会话上下文，起不了子对话' }

    // 子对话能力是软依赖：运行时探测，缺了就明说，不假装在跑。
    if (!canDispatch(ctx)) {
      return { ok: false, problem: '本环境没有子对话能力：可以规划与看状态，但派分跑不了' }
    }
    const subagents = subagentsOf(ctx)

    const activation = await subagents.startActivation({
      provider: 'spawn',
      label: `project_manager ${part.id}`,
      prompt: [{ type: 'text', text: prompt }],
      parent,
      cwd: workspace,
      signal,
      delivery: 'parent',
      outputSchema: REPORT_SCHEMA,
    })

    try {
      const result = await activation.result
      const report = readReport(result)
      if (!report) {
        const reason = result?.stopReason ?? '未知'
        return { ok: false, problem: `子对话没有按约定回报（stopReason: ${reason}）` }
      }
      return { ok: true, report, sessionId: String(activation.childId ?? '') }
    } catch (error) {
      return { ok: false, problem: error instanceof Error ? error.message : String(error) }
    } finally {
      try {
        await activation.dispose?.()
      } catch {
        // 已经结束的激活无需再清理
      }
    }
  }
}

/**
 * 验收通过后给工作区打一个 git 快照，留一个能回去的点。
 *
 * 默认只提交这个部分声明的文件 —— 在别人的仓库里 `add -A` 会把无关的活
 * 一起卷进去。要提交整个工作区得显式配置 `snapshot: all`。
 * 用 stdio:'ignore' 是因为这个沙箱不允许抓子进程的 stdout。
 */
export function snapshotter(workspace, mode) {
  return ({ part } = {}) => {
    if (!existsSync(join(workspace, '.git'))) {
      return { ok: false, problem: '工作区不是 git 仓库，没有打快照' }
    }

    const files = part?.files ?? []
    if (mode !== 'all' && files.length === 0) {
      return { ok: false, problem: '这个部分没有声明文件，没东西可提交' }
    }

    const message = `project_manager: ${part?.id ?? '?'} 完成 — ${part?.title ?? ''}`.trim()
    const addArgs =
      mode === 'all'
        ? ['-C', workspace, 'add', '-A']
        : ['-C', workspace, 'add', '--', ...files]

    try {
      execFileSync('git', addArgs, { stdio: 'ignore' })
      execFileSync('git', ['-C', workspace, 'commit', '--quiet', '-m', message], {
        stdio: 'ignore',
      })
      return { ok: true, message, mode }
    } catch {
      return { ok: false, problem: 'git 提交没成功（可能没有改动、路径不存在，或钩子报错）' }
    }
  }
}

/** 一个部分的来源，必须真的能在 .scratch/<项目>/issues/ 里找到。 */
export function originChecker(workspace) {
  return (originId, slug) => {
    const dir = join(workspace, '.scratch', slug, 'issues')

    try {
      if (!existsSync(dir)) return false
      return readdirSync(dir).some(
        (name) => name === `${originId}.md` || name.startsWith(`${originId}-`),
      )
    } catch {
      // 读不动就当找不到：报「来源找不到」比抛一个 fs 错误更可读。
      return false
    }
  }
}

/**
 * 验收里的产物检查要读文件：只允许读工作区里的东西，读不到就是「不在」。
 * 路径越界按读不到处理，不抛错、也不悄悄读到工作区外面去。
 */
export function readWorkspaceFile(workspace, path) {
  const root = resolve(workspace)
  const absolute = resolve(root, path)

  if (absolute !== root && !absolute.startsWith(root + sep)) return null

  try {
    return readFileSync(absolute, 'utf8')
  } catch {
    return null
  }
}

/** 检查的完整输出另存一份：记录里只留尾巴，事后要能翻全文。 */
export function writeProjectLog(workspace, slug, name, text) {
  const dir = join(workspace, '.scratch', slug, 'logs')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), String(text ?? ''), 'utf8')
}

/**
 * 派分前的固定点：工作区 HEAD 的 SHA，写进子对话的提示词，让它能
 * `git diff <base> -- <声明文件>` 对照自己的改动。
 *
 * 不是 git 仓库、还没有提交、或 git 跑不起来时返回 null —— 子对话那边就按
 * 「查不了 diff」处理：插件照记，不把「没查」当成「没审查」。
 * 输出走文件而不是管道（本沙箱不允许抓子进程的 stdout），与越界检查同一套做法。
 */
export function headCommit(workspace) {
  if (!existsSync(join(workspace, '.git'))) return null

  const captured = runCommandCapture('git rev-parse HEAD', { cwd: workspace })
  if (!captured.ok) return null

  const sha = (captured.output.split(/\r?\n/)[0] ?? '').trim()
  return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : null
}

/**
 * 把随包分发的技能注册进技能目录：三个流程技能 + 两个独立技能。
 *
 * 用原名注册：本机没装同名技能时，用户能按原名手动调用。
 * 但同名注册是 first-wins —— 本机装过同名技能（尤其标了 disable-model-invocation 的）
 * 时，插件这份原名就永远抢不到，所以每个技能另注册一份带前缀的别名，别名不撞车。
 * 五份都只给用户（modelInvocable: false）：流程技能的正文经 manager_flow_skill 取，
 * 独立技能是用户自己手动叫的，都不进模型的可发现面。
 * 别名的正文与原名同源，读顺序见 lib/skills.js 的 readSkillWithSource。
 */
export function registerFlowSkills(ctx) {
  const skills = typeof ctx.get === 'function' ? ctx.get('skills') : undefined
  if (!skills || typeof skills.register !== 'function') return

  for (const skill of skillRegistrations()) {
    // 一个技能注册不上，不该把整个插件拖下水 —— DSH 是「一个插件加载失败，
    // 整条启动链就退出」的。技能名不合规那次已经真实发生过。
    try {
      ctx.effect(() => skills.register(skill), `project_manager: ${skill.name} skill`)
    } catch {
      continue
    }
  }
}

/**
 * 给项目面板挂只读数据路由。
 *
 * `webServer` 是可选能力：没有它的组合（headless）不装界面，也不该因此起不来。
 * 所以不在 `inject` 里要求它，拿不到就安静地少这几条路由。
 *
 * @param {object} ctx 插件上下文
 * @param {Function} stateAt 按显式工作区装配状态机
 * @param {object} [options]
 * @param {(workspace: string) => string | Promise<string>} [options.doctorReport]
 *   自检报告的装配：它要插件配置（快照模式、证据类型）与 ctx，所以由接线那层注入，
 *   这里只把它挂到只读路由上。
 */
export function registerPanelRoutes(ctx, stateAt, { doctorReport = null } = {}) {
  const api = createPanelApi({
    // 写路径复用「按显式工作区装配状态机」，不需要会话上下文。
    createState: ({ workspace }) => stateAt(workspace, null),
    // 面板裁决成功后同样要唤醒主对话：宿主侧按工作区找活跃会话，
    // 找不到就记「待通知」（投递细节在 lib/host.js 的 notifyDecision）。
    notify: (payload) => notifyDecision(ctx, { source: '面板', ...payload }),
  })
  const gate = createGateHandler(api)
  const diag = createDiagApi()
  const doctor = createDoctorApi({ report: doctorReport })

  // 侧栏提示点的全局扫描：宿主知道所有工作区（注册表），浏览器半不必自己找。
  const awaiting = createAwaitingApi({
    listWorkspaces: () => {
      const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
      // 没有注册表就返回 null：路由会据此告诉浏览器「这条我答不了」。
      return typeof registry?.list === 'function' ? registry.list() : null
    },
    waitingInWorkspace: (workspace) => {
      const list = createProjectReader({ workspace }).list()
      return (
        list.ok === true &&
        (list.projects ?? []).some((row) => row.ok === true && row.waiting === true)
      )
    },
  })

  // 读走 resource，写走 handler —— resource 路由只服务 GET/HEAD，
  // 非 GET 会被框架直接回 405，裁决必须自己拥有请求生命周期。
  //
  // webServer 是可选能力（headless 不装界面），但它**不一定在 apply 时就绪**：
  // 冷启动时本插件可能先于它激活，直接取会静默少注册几条路由，面板只剩 404
  // 空响应。延迟注册的细节在 lib/panel-routes.js 里，单独可测。
  registerPanelRoutesOn(ctx, [
    { kind: 'exact', path: `${PANEL_PREFIX}/projects`, auth: 'anonymous', resource: (request) => api.handle(request) },
    { kind: 'exact', path: `${PANEL_PREFIX}/project`, auth: 'anonymous', resource: (request) => api.handle(request) },
    { kind: 'exact', path: `${PANEL_PREFIX}/awaiting`, auth: 'anonymous', resource: (request) => awaiting.handle(request) },
    { kind: 'exact', path: `${PANEL_PREFIX}/diag`, auth: 'anonymous', resource: (request) => diag.handle(request) },
    // 自检：只读、不需要会话武装 —— 面板是用户主动打开的界面。
    { kind: 'exact', path: `${PANEL_PREFIX}/doctor`, auth: 'anonymous', resource: (request) => doctor.handle(request) },
    { kind: 'exact', path: `${PANEL_PREFIX}/gate`, auth: 'anonymous', handler: gate },
  ])
}

/**
 * 回到会话时：工作区里已经画好、但还没立项的地图。`.scratch/<名字>/map.md`。
 *
 * 只探当前会话的工作区（跟「状态跟着会话工作区走」一致），别的目录不看。
 * 不读 `decisions/`，也不算前沿：还剩几张、下一张解哪个，由 wayfinder 正文按工单的
 * `Status:` 自己判断 —— 插件跟工单格式解耦，换一种 tracker 也不会读挂。
 * 按最后改动时间倒序：多张并存时要让用户挑，最近动过的最可能是他刚要接着解的那张。
 */
export function listMaps(workspace) {
  const root = join(workspace, '.scratch')

  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    // 还没有 .scratch 就是没有地图，不是错误。
    return []
  }

  const maps = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue

    const file = join(root, entry.name, 'map.md')
    let modifiedAt
    try {
      const stat = statSync(file)
      if (!stat.isFile()) continue
      modifiedAt = stat.mtime.toISOString()
    } catch {
      // 这个目录不是地图（没有 map.md）：跳过，不报错。
      continue
    }

    maps.push({ name: entry.name, path: `.scratch/${entry.name}/map.md`, modifiedAt })
  }

  return maps.sort(byLastModified)
}

/**
 * 还没有项目时：先看工作区里有没有「画了一半的地图」，再决定交哪段引导。
 *
 * - 工作区已经有项目：这段不接管（返回 null），`/manager` 照旧显示项目状态或它自己的
 *   报错 —— 地图只属于「还没立项」的阶段，有项目时不再提它。
 * - 指定了名字却只找到地图、没有项目：按那张地图「接着解」；名字对不上就返回 null，
 *   把「找不到项目」的原话交回去。
 * - 零张地图：三步流程（wayfinder → to-spec → to-tickets），半成品工作区的「先读懂现状」照旧。
 * - 一张地图：「接着解」短引导，不打三步，也不打棕地调查。
 * - 多张地图：按最后改动时间倒序列出来（项目名 / 路径 / 时间），让用户用
 *   `/manager <项目名>` 指定，插件不替他挑。
 */
export async function bootstrap(
  ctx,
  invocation,
  { toolFlowSkill = TOOL_FLOW_SKILL, requested = '' } = {},
) {
  const workspace = await ctx.workingDirectory.ensure(invocation.agent)

  if (projectSlugs(workspace).length > 0) return null

  const maps = listMaps(workspace)
  const wanted = slugOf(trimmedText(requested))

  if (wanted !== '') {
    const named = maps.find((map) => map.name === wanted)
    return named ? continueOnMap(ctx, invocation, named, toolFlowSkill) : null
  }

  if (maps.length === 0) return startBrief(ctx, invocation, workspace, toolFlowSkill)
  if (maps.length === 1) return continueOnMap(ctx, invocation, maps[0], toolFlowSkill)
  return chooseMap(ctx, invocation, maps, toolFlowSkill)
}

/** 工作区里的项目名（读不动就当没有：引导不该因为读目录失败而变成异常）。 */
function projectSlugs(workspace) {
  try {
    return createFsStore(join(workspace, '.scratch')).listProjects()
  } catch {
    return []
  }
}

/** 零张地图时：照旧交三步流程，半成品工作区再加一段「先读懂现状」。 */
async function startBrief(ctx, invocation, workspace, toolFlowSkill) {
  const survey = surveyWorkspace(workspace)

  const brief = flowBrief()
  const nudged = await nudgeSession(ctx, invocation.agent, brief, invocation.signal)

  const header = nudged.ok
    ? '还没有项目。这条流程已经排进本会话，主对话接下来会从第一步 wayfinder 开始画地图。'
    : `还没有项目。流程在下面；自动排进会话失败了（${nudged.reason}）—— 你回一句「开始」，我就照它做。`

  // 半成品工作区：先理解现状，再谈还缺什么。
  const brownfield = survey.hasWork
    ? [
        '',
        `这个工作区**不是空的**（顶层有：${survey.top.join('、')}）。`,
        '所以在动手之前先做一件事：**读懂它现在是什么**。',
        '  - 读 README、GLOSSARY、docs/adr、入口文件与构建配置；',
        '  - 产出一段「现状摘要」：已经做了什么、用了哪些约定、哪些地方不能动；',
        '  - 这份摘要要成为后面访谈的基础 —— 问「还差什么」，而不是「你想做什么」。',
      ].join('\n')
    : ''

  const warning = await shadowHint(ctx, toolFlowSkill)
  return { kind: 'success', text: `${header}${brownfield}${warning}\n\n${brief}` }
}

/** 探测到一张地图：「接着解」短引导，照旧排进会话；不打三步、不打棕地调查。 */
async function continueOnMap(ctx, invocation, map, toolFlowSkill) {
  const brief = continueBrief(map)
  const nudged = await nudgeSession(ctx, invocation.agent, brief, invocation.signal)

  const header = nudged.ok
    ? '接着上一次的进度：这个工作区已经有一张画了一半的地图，短引导已经排进本会话。'
    : `接着上一次的进度：这个工作区已经有一张画了一半的地图。自动排进会话失败了（${nudged.reason}）—— 你回一句「接着解」，我就照它做。`

  const warning = await shadowHint(ctx, toolFlowSkill)
  return { kind: 'success', text: `${header}\n\n${brief}${warning}` }
}

/** 多张地图：列出来让用户用 `/manager <项目名>` 指定，插件不替他挑。 */
async function chooseMap(ctx, invocation, maps, toolFlowSkill) {
  const brief = mapPicker(maps)
  const nudged = await nudgeSession(ctx, invocation.agent, brief, invocation.signal)

  const header = nudged.ok
    ? `这个工作区有 ${maps.length} 张画了一半的地图，先挑一张。清单已经排进本会话，你指定之后我再接着解。`
    : `这个工作区有 ${maps.length} 张画了一半的地图，先挑一张。自动排进会话失败了（${nudged.reason}）—— 你回一句「接着解 <项目名>」，我就照它做。`

  const warning = await shadowHint(ctx, toolFlowSkill)
  return { kind: 'success', text: `${header}\n\n${brief}${warning}` }
}

/** 本机装了同名「只给用户」技能时的提示：让用工具取正文，而不是指望直接调用。没有就空串。 */
async function shadowHint(ctx, toolFlowSkill) {
  const shadowed = await shadowedSkills(ctx)
  if (shadowed.length === 0) return ''

  return `\n\n注意：本机 ~/.agents/skills/ 里已装同名技能（${shadowed.join('、')}），它们是「只给用户」的，模型调不到。` +
    `这几步请用工具 ${toolFlowSkill} 取正文（它本地优先、包里兜底），不要指望能直接调用同名技能。`
}

/** 有哪些技能被本机同名的「只给用户」条目盖住了。 */
export async function shadowedSkills(ctx) {
  const skills = typeof ctx.get === 'function' ? ctx.get('skills') : undefined
  if (!skills || typeof skills.list !== 'function') return []

  try {
    const list = await skills.list({})
    const byName = new Map(list.map((entry) => [entry.name, entry]))

    return FLOW.map((skill) => skill.name).filter((name) => {
      const entry = byName.get(name)
      return entry !== undefined && entry.invocation?.modelInvocable === false
    })
  } catch {
    return []
  }
}

/**
 * 把「这个版本到底给了什么」摊开 —— 坏在哪个接口上一眼看得到。
 *
 * 它是业务装配（挑能力、拼事实、读工作区），不是接线，所以住在适配器这一层；
 * index 只把它接进命令与工具。
 *
 * 两个入口共用同一份装配：
 * - `doctorReport`：`/manager doctor`，按会话解析工作区，末尾带一行会话武装状态；
 * - `doctorReportForWorkspace`：面板的 `/manager-panel/doctor`，工作区由查询参数给，
 *   不涉及会话，所以不带武装那一行。
 */
export async function doctorReport(ctxRef, agent, { snapshotMode, evidenceTypes, arming } = {}) {
  const workspace = await ctxRef.workingDirectory.ensure(agent)
  const facts = await doctorFacts(ctxRef, workspace, { snapshotMode, evidenceTypes })
  const report = formatDoctorReport(facts)

  // 武装状态单独报一行：它是「工具为什么能调 / 为什么被拒」的答案，不属于技能面。
  return `${report}\n\n${describeArming(arming, agent)}`
}

/** 面板用的自检：显式工作区进去，报告正文出来（不碰会话，也不碰武装）。 */
export async function doctorReportForWorkspace(
  ctxRef,
  workspace,
  { snapshotMode, evidenceTypes } = {},
) {
  return formatDoctorReport(await doctorFacts(ctxRef, workspace, { snapshotMode, evidenceTypes }))
}

/** 自检报告的事实装配：能力、版本、git、技能、配置。两个入口只有这一份。 */
async function doctorFacts(ctxRef, workspace, { snapshotMode, evidenceTypes } = {}) {
  const git = runCommandCapture('git --version', { cwd: workspace })
  const flow = flowSkillRegistrations()
  const standalone = standaloneSkillRegistrations()
  const skills = ctxRef.get?.('skills')

  const detected = detectDshVersion()

  // 四项核心能力先按纯函数算：在不在、缺了会怎样。
  const available = detectCapabilities(ctxRef)

  return {
    version: detected.version,
    versionSource: detected.source,
    expected: detectExpectedRange(),
    workspace,
    projects: createFsStore(join(workspace, '.scratch')).listProjects(),
    capabilities: [
      ...describeCapabilities(available).map((item) => ({
        name: item.name,
        hard: item.hard,
        ok: item.present,
        note: item.consequence,
      })),
      {
        name: 'sessionController.prompt',
        ok: typeof ctxRef.get?.('sessionController')?.prompt === 'function',
        note: '自动把流程排进会话要用',
      },
      {
        name: 'skills.register',
        ok: typeof skills?.register === 'function',
        note: '随包分发技能要用',
      },
      {
        name: 'skills.list',
        ok: typeof skills?.list === 'function',
        note: '检测技能被本机盖住要用',
      },
    ],
    config: { snapshot: snapshotMode, evidenceTypes },
    git: { ok: git.ok, note: git.ok ? git.output.split(/\r?\n/)[0] : git.output || '跑不起来' },
    skills: {
      flow: {
        original: FLOW.map((skill) => skill.name).filter((name) =>
          flow.some((item) => item.name === name),
        ),
        alias: FLOW.map((skill) => skill.alias).filter((name) =>
          flow.some((item) => item.name === name),
        ),
      },
      standalone: {
        original: STANDALONE.map((skill) => skill.name).filter((name) =>
          standalone.some((item) => item.name === name),
        ),
        alias: STANDALONE.map((skill) => skill.alias).filter((name) =>
          standalone.some((item) => item.name === name),
        ),
      },
      shadowed: await shadowedSkills(ctxRef),
    },
  }
}

/** 给当前会话排一条消息，让它真的动起来。失败时把原因带回去，不静默。 */
export async function nudgeSession(ctx, agent, text, signal) {
  try {
    const controller = ctx.get('sessionController')
    if (!controller) return { ok: false, reason: '拿不到 sessionController 服务' }
    if (typeof controller.prompt !== 'function') {
      return { ok: false, reason: 'sessionController 上没有 prompt 方法' }
    }

    // prompt(request, signal) —— 漏传 signal 会在内部 throwIfAborted 上炸。
    const usable = signal ?? new AbortController().signal

    await controller.prompt(
      {
        requestId: `project_manager-flow-${Date.now()}`,
        sessionId: agent.id,
        mode: 'queue',
        content: [{ type: 'text', text }],
      },
      usable,
    )
    return { ok: true }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 裁决通知：用户裁决成功之后，把「用户刚做了什么、请接着做什么」交给当前会话。
 *
 * 两条路共用这一份文案与投递：
 * - 命令路径拿得到会话，直接排进当前会话；
 * - 面板路径没有会话，先按工作区找最近一个活跃会话（`sessionQuery` 按工作区过滤）；
 *   找不到、或排进会话失败，就静默退回「待通知」—— 记到项目目录的 `.notice` 里，
 *   模型下次调用 `manager_*` 工具时由工具结果带回并清掉（见 lib/tool-defs.js）。
 *
 * 通知只是唤醒，不是裁决的一部分：任何失败都只退回「待通知」，不改变裁决结果、也不往外抛。
 */
const NOTICE_FILE = '.notice'

/** 每种用户裁决的「做了什么 + 请接着做什么」。只写一行，不塞需要用户再回答的问题。 */
const DECISION_STEPS = {
  approvePlan: {
    what: () => '批准了计划',
    next: `请接着派分可开工的部分（${TOOL_RUN}）`,
  },
  rejectPlan: {
    what: ({ reason }) => `驳回了计划${becauseOf(reason)}`,
    next: `请按理由改计划（${TOOL_PLAN}）后重新提交批准`,
  },
  resolvePart: {
    what: ({ part }) => `解除了部分 ${partLabel(part)} 的阻塞或中断`,
    next: `请接着派分可开工的部分（${TOOL_RUN}）`,
  },
  confirmPart: {
    what: ({ part }) => `确认了部分 ${partLabel(part)}`,
    next: `请继续：还有可派分的就派分（${TOOL_RUN}），全部过了就做收尾验收（${TOOL_ACCEPT}）`,
  },
  declinePart: {
    what: ({ part, reason }) => `打回了部分 ${partLabel(part)}${becauseOf(reason)}`,
    next: `请带上理由重新派分（${TOOL_RUN}）`,
  },
  acceptProject: {
    what: () => '确认了收尾验收',
    next: '项目完成，不用再动',
  },
  declineAcceptance: {
    what: ({ reason }) => `打回了收尾验收${becauseOf(reason)}`,
    next: `请按理由修改后重跑验收标准，再调 ${TOOL_ACCEPT}`,
  },
  abandonProject: {
    what: () => '放弃了项目',
    next: '除看状态外请停手，不要再派分或验收',
  },
  reopenCriteria: {
    what: () => '重开了验收标准',
    next: '请等用户重新批准计划后再继续',
  },
  reopenContract: {
    what: () => '重新登记了「不许改的文件」',
    next: '请等用户重新批准计划后再继续',
  },
  approveCriteria: {
    what: ({ ids }) => `单独批准了这些标准上的检查：${ids.length > 0 ? ids.join('、') : '（没记下编号）'}`,
    next: `请把按旧检查验过的部分重新派分（${TOOL_RUN}）`,
  },
  migrateProject: {
    what: () => '把旧格式项目升级成了新版',
    next: `请重新提交一份带覆盖的计划（${TOOL_PLAN}），等用户批准`,
  },
}

function becauseOf(reason) {
  return reason === '' ? '' : `，理由：「${reason}」`
}

function partLabel(part) {
  return part === '' ? '（未指明）' : part
}

/** 通知只写一行：把用户理由压成单行并限长，别把长篇大论塞进会话。 */
function oneLine(text, limit = 200) {
  const line = trimmedText(text).replace(/\s+/g, ' ')
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line
}

/**
 * 一句话说清「用户刚做了什么、请接着做什么」。认不出的动作返回 null：
 * 通知只覆盖用户裁决，普通查询（状态、doctor）没有下一步可催。
 */
function decisionNotice({
  source = '命令',
  action,
  project = '',
  part = '',
  ids = [],
  reason = '',
  result = null,
} = {}) {
  const step = DECISION_STEPS[action]
  if (step === undefined) return null

  // 面板只送「用户点了哪一下」，部分编号与标准编号由状态机的回执补上。
  const partId = trimmedText(part) || trimmedText(result?.part?.id)
  const criteriaIds =
    Array.isArray(ids) && ids.length > 0 ? ids.map(trimmedText).filter(Boolean) : (result?.ids ?? [])

  const what = step.what({ part: partId, ids: criteriaIds, reason: oneLine(reason) })
  const name = trimmedText(project) === '' ? '' : `（项目 ${trimmedText(project)}）`
  return `用户刚在${source === '面板' ? '面板' : '命令'}里${what}${name}：${step.next}`
}

/**
 * 记一条「待通知」：裁决成功、但会话不在线时留一笔，
 * 等模型下一次调用 `manager_*` 工具时由结果带回。项目目录不存在就不写
 * （不为一个解析不出的项目名造目录）。
 */
export function writePendingNotice(workspace, project, notice) {
  const text = oneLine(notice, 400)
  if (text === '' || typeof workspace !== 'string' || workspace === '') return false

  const root = join(workspace, '.scratch')
  const slug = trimmedText(project)
  // 项目名会变成目录名：坏名字（含 .. 与路径分隔符）一律不写，不为它造目录。
  if (slug !== '' && checkName(slug) !== '') return false
  const dir = slug === '' ? root : join(root, slug)
  if (!existsSync(dir)) return false

  try {
    appendFileSync(join(dir, NOTICE_FILE), `${text}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

/**
 * 取走这个工作区里所有的「待通知」并清掉：一次工具调用把它们全部带回，
 * 不会在两次调用里重复出现。读不动的条目留在原处，下次再试。
 */
export function takePendingNotices(workspace) {
  if (typeof workspace !== 'string' || workspace === '') return []

  const root = join(workspace, '.scratch')
  const pending = [join(root, NOTICE_FILE)]
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory()) pending.push(join(root, entry.name, NOTICE_FILE))
    }
  } catch {
    return []
  }

  const notices = []
  for (const file of pending) {
    if (!existsSync(file)) continue
    try {
      for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
        const text = line.trim()
        if (text !== '') notices.push(text)
      }
      rmSync(file, { force: true })
    } catch {
      // 读不动或删不掉的留着，下次再试
    }
  }
  return notices
}

/**
 * 裁决成功之后投递通知：先排进会话，送不到就退回「待通知」。
 * @returns {Promise<{mode: 'sent' | 'pending' | 'failed' | 'skipped'}>}
 */
export async function notifyDecision(
  ctxRef,
  {
    workspace = '',
    agent = null,
    sessionId = '',
    source = '命令',
    action,
    project = '',
    part = '',
    ids = [],
    reason = '',
    result = null,
    signal = undefined,
  } = {},
) {
  const notice = decisionNotice({ source, action, project, part, ids, reason, result })
  if (notice === null) return { mode: 'skipped' }

  try {
    const target = await noticeTarget(ctxRef, { workspace, agent, sessionId })
    if (target !== null) {
      const nudged = await nudgeSession(ctxRef, target, notice, signal)
      if (nudged.ok) return { mode: 'sent' }
    }
  } catch {
    // 找不到会话、排不进去：都按「没送到」处理
  }

  return writePendingNotice(workspace, project, notice) ? { mode: 'pending' } : { mode: 'failed' }
}

/** 通知发给谁：命令路径有会话，面板路径按工作区找最近一个活跃的主对话会话。 */
async function noticeTarget(ctxRef, { workspace, agent, sessionId }) {
  const explicit = trimmedText(sessionId)
  if (explicit !== '') return { id: explicit }
  if (typeof agent?.id === 'string' && agent.id !== '') return agent
  const found = await activeSessionInWorkspace(ctxRef, workspace)
  return found === null ? null : { id: found }
}

/**
 * 按工作区找最近一个活跃的**主对话**会话：面板路径专用。
 *
 * 查得到就用 `sessionQuery.filterSessions`（工作区 + live）；DSH 没提供这项能力
 * 就返回 null —— 调用方退回「待通知」，这本来就是正式方案。
 * 子对话也活在同一工作区，但它不是主对话，跳过（它有 parentSession / origin）。
 */
export async function activeSessionInWorkspace(ctxRef, workspace) {
  const path = trimmedText(workspace)
  if (path === '') return null

  let query
  try {
    query = ctxRef?.get?.('sessionQuery')
  } catch {
    return null
  }
  if (typeof query?.filterSessions !== 'function') return null

  try {
    const records = await query.filterSessions([
      { kind: 'cwd', values: [path] },
      { kind: 'availability', values: ['live'] },
    ])
    const main = (Array.isArray(records) ? records : []).find(
      (record) =>
        typeof record?.header?.id === 'string' &&
        record.header.id !== '' &&
        record.header.origin !== 'subagent' &&
        !record.header.parentSession,
    )
    return main === undefined ? null : String(main.header.id)
  } catch {
    return null
  }
}

/** 回报只认 outputSchema 校验过的结构化对象；拿不到就是没按约定回报。 */
export function readReport(result) {
  return result?.structured && typeof result.structured === 'object' ? result.structured : null
}
