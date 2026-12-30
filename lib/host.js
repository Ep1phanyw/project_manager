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
import {
  describeSkillEntry,
  detectDshVersion,
  detectExpectedRange,
  formatDoctorReport,
} from './doctor.js'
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
  flowSkillRegistrations,
  newProjectBrief,
  skillRegistrations,
  standaloneSkillRegistrations,
} from './skills.js'
import { checkName, slugOf, trimmedText } from './text.js'
import { TOOL_ACCEPT, TOOL_FLOW_SKILL, TOOL_PLAN, TOOL_RUN } from './tool-defs.js'
import { surveyWorkspace } from './workspace.js'

/**
 * 子对话报告的形状：status / summary / evidence，报完成时再加三段 review。
 *
 * DSH 0.4 起 `startActivation` 不再收 `outputSchema`，`SubagentResult` 也没有
 * `structured`：子对话把这份 JSON 作为最终助手回复交回来，插件解析后仍用
 * `checkReport` 逐条校验。这份声明留着约定字段与测试（解析见 `parseReportText`）。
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
 * 的实现方式。DSH 0.4 起不再传 outputSchema：子对话的最终助手文本里带一份
 * JSON 报告，由 `readReport` 解析（旧版仍兼容 structured 对象）；报告内容是否
 * 合规仍交给 `checkReport` 判断。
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
 * 每个技能注册原名与带前缀的别名两份，正文同源（读顺序见 lib/skills.js 的
 * readSkillWithSource）。同名时谁胜出由宿主注册表按优先级决定 —— 这里不假设
 * 「本机同名技能一定盖过插件」；doctor 按注册表实际胜出的条目判断（见 diagnoseSkillShadowing）。
 * 别名不撞车，任何机器上都能按前缀手动调用。
 * 十份都只给用户（modelInvocable: false）：流程技能的正文经 manager_flow_skill 取，
 * 独立技能是用户自己手动叫的，都不进模型的可发现面。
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
 * 工作区在磁盘上的主目录 —— 兼容 0.3 与 0.4 两种注册表条目。
 *
 * 0.4 起 `Workspace` 不再带 `path`：目录挪到默认环境上，要通过
 * `registry.environments.mainDirectory(defaultEnvironmentId)` 读；旧版条目
 * 仍可能直接给 path / root / dir。读不到就返回空串，由调用方跳过这个条目
 * （别让一个坏工作区拖住整份列表）。
 */
export function workspaceDirectory(registry, workspace) {
  for (const key of ['path', 'root', 'dir']) {
    const value = workspace?.[key]
    if (typeof value === 'string' && value !== '') return value
  }
  const environments = registry?.environments
  const mainDirectory = environments?.mainDirectory
  const id = workspace?.defaultEnvironmentId
  if (typeof mainDirectory === 'function' && typeof id === 'string' && id !== '') {
    try {
      const value = mainDirectory.call(environments, id)
      if (typeof value === 'string' && value !== '') return value
    } catch {
      // 环境记录读不动：当成没有可用目录
    }
  }
  return ''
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
    listWorkspaces: async () => {
      const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
      // 没有注册表就返回 null：路由会据此告诉浏览器「这条我答不了」。
      if (typeof registry?.list !== 'function') return null
      const workspaces = await registry.list()
      if (!Array.isArray(workspaces)) return workspaces
      // 0.4 的 Workspace 没有 path：在宿主这层补成默认环境的主目录，
      // 面板半只认 path（0.3 的 path 原样保留）。
      return workspaces.map((workspace) => {
        // 标题在 0.4 里可能是原型 getter，展开会丢：显式抄出来。
        const title =
          typeof workspace?.title === 'string'
            ? workspace.title
            : typeof workspace?.name === 'string'
              ? workspace.name
              : ''
        return { ...workspace, title, path: workspaceDirectory(registry, workspace) }
      })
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
 * 按最后改动时间倒序：多张并存时最近的排前面 —— 裸 `/manager` 把它们交给新建项目
 * 引导提一句，`/manager <项目名>` 则按名字精确找一张。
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
 * 敲 `/manager` 回到会话时，宿主侧交哪段引导 —— 会话入口只有这一处。
 *
 * 两种进法：
 * - **不带项目名（裸 `/manager`）**：任何会话都进**新建项目流程**，
 *   由 `newProjectEntry` 把引导排进会话；工作区已有项目也不拦（`/manager status`
 *   才是看状态）。这是 0.8.0 的入口。
 * - **带项目名**：只有「这个名字对上一张还没立项的地图」时才接管，按那张地图
 *   「接着解」（`continueOnMap`）；对不上就返回 null，把状态机 / 读取层的原话交回去。
 *   地图只属于「还没立项」的阶段，所以这条路仍然先看项目清单：有项目就不接管。
 */
export async function bootstrap(
  ctx,
  invocation,
  { toolFlowSkill = TOOL_FLOW_SKILL, requested = '' } = {},
) {
  const wanted = slugOf(trimmedText(requested))

  // 裸 /manager：不看现有项目，直接排「新建项目引导」。
  if (wanted === '') return newProjectEntry(ctx, invocation, { toolFlowSkill })

  const workspace = await ctx.workingDirectory.ensure(invocation.agent)
  if (projectSlugs(workspace).length > 0) return null

  const named = listMaps(workspace).find((map) => map.name === wanted)
  return named ? continueOnMap(ctx, invocation, named, toolFlowSkill, workspace) : null
}

/** 工作区里的项目名（读不动就当没有：引导不该因为读目录失败而变成异常）。 */
function projectSlugs(workspace) {
  try {
    return createFsStore(join(workspace, '.scratch')).listProjects()
  } catch {
    return []
  }
}

/**
 * 裸 `/manager` 的新建项目入口：排一句短回话给用户，再把「新建项目引导」排进会话。
 *
 * 它**不看项目状态** —— 工作区里已经有多少项目都不改变流程，只用来在回话里先提一句
 * （「已有 N 个项目」，不拦新建）。引导正文在 `lib/skills.js` 的 `newProjectBrief`；
 * 排进会话复用 `nudgeSession` 那条缝，失败时把原因交给用户，不静默。
 */
async function newProjectEntry(ctx, invocation, { toolFlowSkill = TOOL_FLOW_SKILL } = {}) {
  const workspace = await ctx.workingDirectory.ensure(invocation.agent)
  const projects = projectSlugs(workspace)
  const maps = listMaps(workspace)
  const brief = newProjectBrief({ projects, maps, survey: surveyWorkspace(workspace) })

  const nudged = await nudgeSession(ctx, invocation.agent, brief, invocation.signal)

  // 已有项目先提一句：它们是别的项目，不拦这次新建，也不改变流程。
  const existing =
    projects.length > 0
      ? `这个工作区已有 ${projects.length} 个项目：${projects.join('、')}。新建的是另一个项目，它们不受影响；想看旧的用 /manager status 或 /manager <项目名>。`
      : '这个工作区还没有项目。'

  const header = nudged.ok
    ? `已开始新建项目流程：引导已经排进本会话，主对话会${projects.length > 0 ? '先读已有项目文档、再看工作区现状' : '先看一眼工作区现状'}，再来问你需求。`
    : `已开始新建项目流程：引导在下面（自动排进会话失败了：${nudged.reason}）—— 你回一句「开始」，我就照它做。`

  const warning = await shadowHint(ctx, toolFlowSkill, workspace)

  // 排得进会话就只回一句短话；排不进才把引导正文摊出来，别让流程断在这儿。
  return {
    kind: 'success',
    text: nudged.ok
      ? `${existing}\n\n${header}${warning}`
      : `${existing}\n\n${header}${warning}\n\n${brief}`,
  }
}

/** 这个名字对上一张地图：「接着解」短引导排进会话；不从头访谈，也不打三步流程。 */
async function continueOnMap(ctx, invocation, map, toolFlowSkill, workspace) {
  const brief = continueBrief(map)
  const nudged = await nudgeSession(ctx, invocation.agent, brief, invocation.signal)

  const header = nudged.ok
    ? '接着上一次的进度：这个工作区已经有一张画了一半的地图，短引导已经排进本会话。'
    : `接着上一次的进度：这个工作区已经有一张画了一半的地图。自动排进会话失败了（${nudged.reason}）—— 你回一句「接着解」，我就照它做。`

  const warning = await shadowHint(ctx, toolFlowSkill, workspace)
  return { kind: 'success', text: `${header}\n\n${brief}${warning}` }
}

/** 随包流程技能的原名在注册表里被别人盖住时的提示：让用工具取正文，而不是指望直接调用。没有就空串。 */
async function shadowHint(ctx, toolFlowSkill, workspace) {
  const { shadowed } = await diagnoseSkillShadowing(ctx, { workspace })
  if (shadowed.length === 0) return ''

  return `\n\n注意：插件注册的流程技能原名被别的同名条目盖住（${shadowed.map(describeSkillEntry).join('、')}），模型调不到插件注册的那份原名。` +
    `这几步请用工具 ${toolFlowSkill} 取正文（它本地优先、包里兜底），不要指望能直接调用同名技能。`
}

/**
 * 同名技能诊断：只看注册表实际让谁胜出，不按条目属性猜优先级。
 *
 * `skills.list` 每个名字只给出胜出的那一条（带 `provider` / `source` / `path`），不列出落选者。
 * 所以不能拿「同名条目 modelInvocable:false」当被盖住的证据 —— 插件自己注册的条目也是
 * modelInvocable:false，rc.4 上正是它胜出，旧判断因此误报。判定分四种：
 *
 * - 胜出的是插件 runtime 注册的那份（provider 为 runtime，正文与 flowSkillRegistrations() 生成的一致）→ byPlugin；
 * - 胜出的是别的条目（provider 不是 runtime，或 runtime 但正文和来源都不是我们这份）→ shadowed，带上来源证据；
 * - 条目缺 provider / source，拿不到正文确认是不是我们那份，或 runtime 的来源相同但正文对不上（可能是插件启动时的旧正文）→ unknown，不下结论；
 * - 读不到注册表（skills.list 不可用 / 调用失败）→ unavailable，不下结论。
 *
 * 注册表里根本没有这个原名的，不算被盖住，也不猜（不记入任何一类）。
 * `workspace` 传给 list 作为 cwd，这样项目级技能目录（比 runtime 更优先）也会被看见。
 *
 * @returns {Promise<{ byPlugin: string[], shadowed: object[], unknown: {name: string, reason: string}[], unavailable: string }>}
 */
export async function diagnoseSkillShadowing(ctx, { workspace } = {}) {
  const verdict = { byPlugin: [], shadowed: [], unknown: [], unavailable: '' }
  const skills = typeof ctx?.get === 'function' ? ctx.get('skills') : undefined
  if (!skills || typeof skills.list !== 'function') {
    verdict.unavailable = 'skills.list 不可用'
    return verdict
  }

  let list
  try {
    list = await skills.list(workspace === undefined ? {} : { cwd: workspace })
  } catch (error) {
    verdict.unavailable = `skills.list 调用失败：${error instanceof Error ? error.message : String(error)}`
    return verdict
  }
  if (!Array.isArray(list)) {
    verdict.unavailable = 'skills.list 没有返回条目列表'
    return verdict
  }

  const byName = new Map()
  for (const entry of list) {
    if (entry && typeof entry.name === 'string' && !byName.has(entry.name)) byName.set(entry.name, entry)
  }
  const registrations = flowSkillRegistrations()

  for (const skill of FLOW) {
    // 插件这次没注册出这个原名（例如随包正文缺失）时，没有「插件注册的原名」可谈，不归入任何一类。
    const expected = registrations.find((item) => item.name === skill.name)
    if (expected === undefined) continue
    const entry = byName.get(skill.name)
    if (entry === undefined) continue

    const provider = typeof entry.provider === 'string' ? entry.provider : ''
    const source = typeof entry.source === 'string' ? entry.source : ''
    if (provider === '' || source === '') {
      verdict.unknown.push({ name: skill.name, reason: '注册表条目没给出 provider / source' })
      continue
    }

    if (provider === 'runtime') {
      const content = await registeredContent(skills, skill.name, workspace)
      if (content === null) {
        verdict.unknown.push({
          name: skill.name,
          reason: '拿不到胜出条目的正文，确认不了是不是插件注册的那份',
        })
        continue
      }
      if (content === expected.content) {
        verdict.byPlugin.push(skill.name)
        continue
      }
      // 来源相同但正文对不上：可能是别的条目，也可能是插件启动时注册的旧正文；分不清就不下结论。
      if (source === expected.source) {
        verdict.unknown.push({
          name: skill.name,
          reason: 'runtime 条目的正文与当前插件注册的不一致，判断不了是别的条目盖住还是插件注册的旧正文',
        })
        continue
      }
    }

    verdict.shadowed.push({
      name: skill.name,
      source,
      provider,
      ...(typeof entry.path === 'string' && entry.path ? { path: entry.path } : {}),
    })
  }

  return verdict
}

/**
 * 从注册表读胜出条目的正文；读不到（没有 get / 调用失败 / 没正文）返回 null。
 * cwd 与 list 用同一份：让正文按同一个工作区上下文解析，别出现「list 在一个工作区、get 在另一个」。
 */
async function registeredContent(skills, name, workspace) {
  if (typeof skills.get !== 'function') return null
  try {
    const definition = await skills.get(name, workspace === undefined ? {} : { cwd: workspace })
    return typeof definition?.content === 'string' ? definition.content : null
  } catch {
    return null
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
  const shadowing = await diagnoseSkillShadowing(ctxRef, { workspace })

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
        note: '检测同名技能优先级要用',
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
      byPlugin: shadowing.byPlugin,
      shadowed: shadowing.shadowed,
      unknown: shadowing.unknown,
      unavailable: shadowing.unavailable,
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

/**
 * 子对话的最终文本：DSH 0.4 的 `SubagentResult.output` 是 ContentBlock[]，
 * 只取 text 块拼起来；旧版 / 测试里直接给字符串也认。
 */
export function reportText(result) {
  if (!result || typeof result !== 'object') return ''
  if (typeof result.output === 'string') return result.output
  if (!Array.isArray(result.output)) return ''
  return result.output
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/** 只把 JSON 对象当报告；数组 / 标量不算。 */
function jsonObject(text) {
  try {
    const value = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

/**
 * 从 start 处的 `{` 找到配对的 `}`（字符串里的括号不算）。找不到返回 -1。
 */
function objectEnd(text, start) {
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
    } else if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/**
 * 从最终文本里找出报告 JSON：子对话可能直接回 JSON、放在 ```json 代码块里，
 * 或在前后带一点说明。返回第一个带 status 的对象（没有就退回第一个解析出的
 * 对象）；报告内容本身合不合规不在这里判，交给 `checkReport`。
 */
export function parseReportText(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed === '') return null

  const values = []
  const direct = jsonObject(trimmed)
  if (direct !== null) values.push(direct)

  const fence = /```[^\r\n]*\r?\n([\s\S]*?)```/g
  let match
  while ((match = fence.exec(trimmed)) !== null) {
    const value = jsonObject(match[1].trim())
    if (value !== null) values.push(value)
  }

  for (let start = trimmed.indexOf('{'); start !== -1; start = trimmed.indexOf('{', start + 1)) {
    const end = objectEnd(trimmed, start)
    if (end === -1) continue
    const value = jsonObject(trimmed.slice(start, end + 1))
    if (value !== null) values.push(value)
  }

  return values.find((value) => typeof value.status === 'string') ?? values[0] ?? null
}

/**
 * 读一份子对话回报：先看 stopReason（非 completed 一律算没回报），再兼容
 * 旧版的 structured 对象，最后从 0.4 的最终助手文本里解析 JSON。
 * 拿到后再由 `checkReport` 做语义校验。
 */
export function readReport(result) {
  if (!result || typeof result !== 'object') return null
  if (result.stopReason !== undefined && result.stopReason !== 'completed') return null
  if (result.structured && typeof result.structured === 'object' && !Array.isArray(result.structured)) {
    return result.structured
  }
  return parseReportText(reportText(result))
}
