/**
 * 面板的 JSON 路由 —— 宿主半与浏览器半之间唯一的通道。
 *
 * 文档明确不建议「宿主出 HTML、页面里 iframe 嵌入」（拿不到主题、明暗切换、
 * locale），而 typert Remote 对第三方手写 bundle 需要生成管线；所以走同一台
 * GUI 服务器上的一条只读路由，页面 fetch 轮询。
 *
 * 读取入口只读：列表与详情只接 GET，别的方法 405。另有一条 POST 裁决入口 ——
 * 批准、打回、确认、解除阻塞都走它，它只把裁决给出的动作名转发给状态机，
 * 不自己判断该做哪件事。真正的解析在 project-reader 里，视图模型的翻译在
 * panel-data 里，这里只做参数校验、序列化，以及把错误原样交回去。
 */

import { isAbsolute } from 'node:path'

import { formatApprovalMaterial } from './format.js'
import { projectDetail } from './panel-data.js'
import { listOf, reasonOf, trimmedText } from './text.js'
import { createProjectReader } from './project-reader.js'

export const PANEL_PREFIX = '/manager-panel'
const PROJECTS_PATH = `${PANEL_PREFIX}/projects`
const PROJECT_PATH = `${PANEL_PREFIX}/project`
const GATE_PATH = `${PANEL_PREFIX}/gate`

/**
 * 面板能替用户提交的动作 —— 就是状态机上那几个「只认 user」的方法。
 * 名单短而固定：这是宿主的写入口，不是通用调用器。
 *
 * 前七个是「等你裁决」的四种裁决（见 ADR-0005）；后五个是详情页「更多操作」
 * 里的维护动作（见 ADR-0009）。动作名与状态机的方法同名 —— 面板不另起一套动词。
 */
const DECISIONS = new Set([
  'approvePlan',
  'rejectPlan',
  'resolvePart',
  'confirmPart',
  'declinePart',
  'acceptProject',
  'declineAcceptance',
  // 维护动作：放弃项目、重开验收标准、重新钉契约、单独批准检查、迁移旧格式。
  'abandonProject',
  'reopenCriteria',
  'reopenContract',
  'approveCriteria',
  'migrateProject',
])

/** 成功之后给用户的一句话。这是文案，不是规则；规则在状态机里。 */
const DONE = {
  approvePlan: () => '计划已批准',
  rejectPlan: () => '计划已驳回',
  resolvePart: (result) => `部分 ${result.part.id} 已解除，可以重新派分`,
  confirmPart: (result) => `部分 ${result.part.id} 已确认，循环可以继续了`,
  declinePart: (result) => `部分 ${result.part.id} 已打回，会重新派分`,
  acceptProject: () => '收尾验收已确认 —— 项目完成',
  declineAcceptance: () => '收尾验收已打回，改完再跑一遍验收标准',
  // 下面五句显示在面板的「更多操作」上：和面板按钮一样用大白话（ADR-0009 第 6 条）。
  abandonProject: () => '项目已放弃 —— 文件都留着当存档，除看状态以外不会再动它',
  reopenCriteria: (result) =>
    `已按现在的清单重新读入 ${result.count} 条「怎样算做完」，等你重新点头；点头之后才能接着做`,
  reopenContract: (result) =>
    `已重新登记 ${result.count} 个「不许改的文件」，等你重新点头；点头之后才能接着做`,
  approveCriteria: (result) => {
    const base = `已批准这几条的核对方法：${result.ids.join('、')}`
    // 批准之前已经展示过新声明；回执再摊开一次，说明这次收下的是哪些声明。
    if (!Array.isArray(result.approved) || result.approved.length === 0) return base
    return `${base}\n\n${formatApprovalMaterial(result.approved, {
      title: '这次批准的核对方法及其声明：',
      note: '只批准了这几条；其余核对方法不受影响。',
    })}`
  },
  migrateProject: (result) =>
    `已升级成新版（备份在 ${result.backup}）：${result.count} 条旧标准改成靠你亲眼判断` +
    (result.approved ? '，原来的批准保留了下来' : '，旧计划要重新交一份'),
}

/**
 * @param {object} [options]
 * @param {(input: { workspace: string }) => object} [options.createReader] 注入读取入口（测试用）
 * @param {(input: { workspace: string }) => object | null} [options.createState] 注入状态机
 * @param {(payload: object) => unknown} [options.notify] 裁决成功后的唤醒通知（宿主侧投递）
 */
export function createPanelApi({
  createReader = createProjectReader,
  createState = null,
  notify = null,
} = {}) {
  async function handle(request) {
    // 读与写共用一条前缀路由：读走 GET，裁决走 POST。
    const url = new URL(request.url)

    if (request.method === 'POST') return handleGate(request, url)

    if (request.method !== 'GET') {
      return json(405, { ok: false, problem: '面板路由只支持 GET 与 POST（裁决）' })
    }

    if (url.pathname === PROJECTS_PATH || url.pathname === PROJECT_PATH) {
      const workspace = (url.searchParams.get('workspace') ?? '').trim()
      if (!workspace) return json(400, { ok: false, problem: '缺少 workspace 参数' })
      if (!isAbsolute(workspace)) {
        return json(400, { ok: false, problem: `workspace 必须是绝对路径：${workspace}` })
      }

      const reader = createReader({ workspace })

      if (url.pathname === PROJECTS_PATH) {
        // 数据问题（工作区不存在、某个项目读不懂）都不是协议错误，仍然 200：
        // 面板据此显示可读文案，而不是当成网络失败。
        return json(200, reader.list())
      }

      const name = (url.searchParams.get('name') ?? '').trim()
      if (!name) return json(400, { ok: false, problem: '缺少 name 参数' })

      const result = reader.read(name)
      if (!result.ok) return json(200, result)
      return json(200, projectDetail(result.project, { updatedAt: result.updatedAt }))
    }

    return json(404, { ok: false, problem: `没有这条面板路由：${url.pathname}` })
  }

  /**
   * 用户裁决：四张裁决卡 + 详情页「更多操作」里的五个维护动作。
   *
   * 写操作只接受**同源** POST —— 本机端口能被任意本机页面访问，没有这道校验
   * 等于给所有本机网页开了一个改项目状态的入口。
   */
  async function handleGate(request, url) {
    if (url.pathname !== GATE_PATH) {
      return json(404, { ok: false, problem: `没有这条面板路由：${url.pathname}` })
    }
    if (!sameOrigin(request)) {
      return json(403, { ok: false, problem: '跨源请求被拒：面板的写操作只接受同源请求' })
    }
    if (!createState) {
      return json(500, { ok: false, problem: '宿主没有接上状态机，裁决无处提交' })
    }

    let body
    try {
      body = await request.json()
    } catch {
      return json(400, { ok: false, problem: '请求体不是合法 JSON' })
    }

    const workspace = trimmedText(body?.workspace)
    const name = trimmedText(body?.name)
    const gate = trimmedText(body?.gate)
    const reason = trimmedText(body?.reason)

    if (!workspace) return json(400, { ok: false, problem: '缺少 workspace' })
    if (!isAbsolute(workspace)) {
      return json(400, { ok: false, problem: `workspace 必须是绝对路径：${workspace}` })
    }
    if (!name) return json(400, { ok: false, problem: '缺少项目名' })

    const state = createState({ workspace })

    // 面板不判定「该做哪个动作」：浏览器半读宿主的裁决，把动作名原样送回来。
    // 这里只核对它是不是一个允许的用户裁决，再以用户身份调状态机的同名方法。
    // 名单之外的一律拒 —— 这是宿主的写入口，不能当成通用的方法调用器。
    if (!DECISIONS.has(gate)) {
      return json(400, { ok: false, problem: `不认识的裁决：${gate || '（空）'}` })
    }

    const input = { by: 'user', project: name, reason }
    const part = trimmedText(body?.part)
    if (part) input.part = part

    // 单独批准检查要指名哪几条标准：浏览器半勾选，路由只透传，不替它选「全批」。
    if (Array.isArray(body?.ids)) input.ids = listOf(body.ids)

    const result = state[gate](input)
    if (!result.ok) return json(200, { ok: false, problem: result.problem })

    // 裁决已成功：先把「用户刚做了什么」交给宿主去唤醒主对话（找不到会话就记「待通知」）。
    // 通知出问题不能影响裁决本身 —— 这里等它投递完（测试与旋钮都只走这一条路），但吞掉异常。
    if (typeof notify === 'function') {
      try {
        await notify({
          workspace,
          project: name,
          action: gate,
          part: input.part ?? '',
          ids: input.ids ?? [],
          reason: input.reason ?? '',
          result,
        })
      } catch {
        // 静默：裁决已经写进状态，通知只是唤醒
      }
    }

    return json(200, { ok: true, text: DONE[gate](result) })
  }

  return { handle }
}

/**
 * 跨站请求必须带自己的 Origin，所以「有 Origin 且与 Host 不一致」一定拒。
 * 桌面端页面以 file:// 承载时 Origin 会是 null 或缺失 —— 那不是跨站页面，
 * 放行；真正的跨站页面不会省略 Origin。
 */
function sameOrigin(request) {
  const origin = request.headers.get('origin')
  const host = request.headers.get('host')
  if (!origin || origin === 'null') return true
  if (!host) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/**
 * 把面板路由挂到 webServer 上。
 *
 * webServer 是可选能力（headless 组合里没有它，插件照样要能加载），
 * 但它**不一定在 apply 时就绪**：冷启动时本插件可能先于它激活，这时
 * `ctx.get('webServer')` 是 undefined，直接跳过会让路由静默消失，
 * 面板只能读到 404 空响应。所以优先用 `ctx.inject(['webServer'], …)`，
 * 服务就绪时回调；没有 inject 的上下文（旧内核或测试替身）再退回即时注册。
 *
 * @param {object} ctx 插件上下文
 * @param {Array<object>} routes 要注册的路由（`WebRoute` / `WebResourceRoute`）
 * @returns {'deferred' | 'immediate' | 'skipped'} 实际走的哪条路（便于测试断言）
 */
export function registerPanelRoutesOn(ctx, routes) {
  const register = (scope, webServer) => {
    for (const route of routes) {
      scope.effect(
        () => webServer.register(route),
        `project_manager: panel route ${route.path}`,
      )
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (scope) => {
      const webServer = scope.webServer
      if (!webServer || typeof webServer.register !== 'function') return
      register(scope, webServer)
    })
    return 'deferred'
  }

  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  if (!webServer || typeof webServer.register !== 'function') return 'skipped'
  register(ctx, webServer)
  return 'immediate'
}

/**
 * 「哪些工作区有项目在等用户」—— 侧栏提示点靠它做全局扫描。
 *
 * 工作区列表由宿主的工作区注册表给：客户端图标不一定拿得到 `useWorkspaces`，
 * 也不能指望它把「记住的路径」当真相。这里只做汇总，判定仍由状态机给。
 *
 * @param {object} options
 * @param {() => Array<{ path?: string, title?: string }> | Promise<unknown>} options.listWorkspaces
 * @param {(path: string) => boolean} options.waitingInWorkspace
 */
export function createAwaitingApi({ listWorkspaces, waitingInWorkspace, cacheMs = 3000 } = {}) {
  let cached = null
  let cachedAt = 0

  async function handle(request) {
    if (request.method !== 'GET') {
      return json(405, { ok: false, problem: '这条路由只支持 GET' })
    }

    const now = Date.now()
    if (cached !== null && now - cachedAt < cacheMs) return json(200, cached)

    let list = null
    try {
      const raw = await listWorkspaces()
      list = Array.isArray(raw) ? raw : null
    } catch {
      list = null
    }
    // 拿不到工作区注册表：如实说「这条我答不了」，让浏览器退回自己的退路，
    // 而不是回一个空清单把提示点灭掉。
    if (list === null) return json(200, { ok: true, workspaces: [], unsupported: true })

    const workspaces = []
    for (const workspace of list) {
      // 注册表的条目字段名按版本可能不同：认几个常见的，认不出就跳过。
      const path =
        typeof workspace?.path === 'string'
          ? workspace.path
          : typeof workspace?.root === 'string'
            ? workspace.root
            : typeof workspace?.dir === 'string'
              ? workspace.dir
              : ''
      if (path === '') continue
      let waiting = false
      try {
        waiting = waitingInWorkspace(path) === true
      } catch {
        // 这个工作区读不动：当成没有在等，别让一个坏目录拖住整份清单。
        waiting = false
      }
      const title =
        typeof workspace?.title === 'string'
          ? workspace.title
          : typeof workspace?.name === 'string'
            ? workspace.name
            : ''
      workspaces.push({ path, title, waiting })
    }

    cached = { ok: true, workspaces }
    cachedAt = now
    return json(200, cached)
  }

  return { handle }
}

/**
 * 客户端自检的落点：浏览器半把「我跑到哪了」写进宿主内存，方便排查
 * 「提示点不亮」这类只在浏览器里发生的问题。
 *
 * 每种事件只留最后一次 + 次数：要是按条数留，5 秒一次的 scan 会把 apply / icon
 * 这类只发生一次的事件冲掉，排查时恰好看不到。
 */
export function createDiagApi() {
  const events = new Map()

  function handle(request) {
    if (request.method !== 'GET') {
      return json(405, { ok: false, problem: '这条路由只支持 GET' })
    }
    const url = new URL(request.url)
    const event = (url.searchParams.get('event') ?? '').trim().slice(0, 40)
    if (event !== '') {
      // 这是个写入口：任何本机页面都能灌数据的话，自检结论就不可信了。
      if (!sameOrigin(request)) {
        return json(403, { ok: false, problem: '自检上报只接受同源请求' })
      }
      const detail = {}
      for (const [key, value] of url.searchParams) {
        if (key === 'event') continue
        detail[key] = value.slice(0, 200)
      }
      const previous = events.get(event)
      // 事件名也限个量：调用方传什么都存的话，内存会一直长。
      if (previous === undefined && events.size >= 50) {
        return json(200, { ok: true, events: events.size })
      }
      events.set(event, {
        event,
        at: new Date().toISOString(),
        count: (previous?.count ?? 0) + 1,
        detail,
      })
      return json(200, { ok: true, events: events.size })
    }
    return json(200, { ok: true, events: [...events.values()] })
  }

  return { handle }
}

/**
 * 自检（doctor）的只读路由：面板顶部的「自检」抽屉读它。
 *
 * 装配留在宿主侧（版本、能力、git、技能注册、配置都要 `ctx` 与插件配置才读得到），
 * 由 `report(workspace)` 注入；这里只做参数校验与序列化，和其余只读路由同一套约定。
 * 它**不经过会话武装**：面板是用户主动打开的界面，与 `/manager` 的武装无关。
 *
 * @param {object} [options]
 * @param {(workspace: string) => string | Promise<string>} [options.report] 把工作区换成报告正文
 */
export function createDoctorApi({ report = null } = {}) {
  async function handle(request) {
    if (request.method !== 'GET') {
      return json(405, { ok: false, problem: '自检路由只支持 GET' })
    }
    if (typeof report !== 'function') {
      return json(500, { ok: false, problem: '宿主没有接上自检装配，面板跑不了 doctor' })
    }

    const url = new URL(request.url)
    const workspace = (url.searchParams.get('workspace') ?? '').trim()
    if (!workspace) return json(400, { ok: false, problem: '缺少 workspace 参数' })
    if (!isAbsolute(workspace)) {
      return json(400, { ok: false, problem: `workspace 必须是绝对路径：${workspace}` })
    }

    try {
      const text = await report(workspace)
      return json(200, { ok: true, workspace, text: String(text ?? '') })
    } catch (error) {
      // 自检跑不起来本身就是要让人看见的结论：把宿主原文交回去，别回空响应。
      return json(200, { ok: false, workspace, problem: `自检没跑起来：${reasonOf(error)}` })
    }
  }

  return { handle }
}

/** 裁决路由的 HTTP 壳：IncomingMessage → Request → api.handle → ServerResponse。 */
export function createGateHandler(api, { maxBody = 64 * 1024 } = {}) {
  return async function handleGateRequest(req, res) {
    try {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, problem: '面板裁决只接受 POST' }, { allow: 'POST' })
        return
      }

      const body = await readBody(req, maxBody)
      const host = req.headers?.host ?? 'localhost'
      const request = new Request(new URL(req.url ?? '/', `http://${host}`), {
        method: 'POST',
        headers: {
          origin: req.headers?.origin ?? '',
          host,
          'content-type': req.headers?.['content-type'] ?? 'application/json',
        },
        body,
      })

      const response = await api.handle(request)
      res.statusCode = response.status
      response.headers.forEach((value, key) => res.setHeader(key, value))
      res.end(await response.text())
    } catch (error) {
      send(res, 500, { ok: false, problem: `面板裁决没跑起来：${reasonOf(error)}` })
    }
  }
}

async function readBody(req, maxBody) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBody) throw new Error('请求体太大')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function send(res, status, payload, extra = {}) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  for (const [key, value] of Object.entries(extra)) res.setHeader(key, value)
  res.end(JSON.stringify(payload))
}

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}
