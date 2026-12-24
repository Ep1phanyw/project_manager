/**
 * 项目面板的浏览器半 —— 手写、零构建，由 DSH 的模块加载器注册。
 *
 * 只做「摊开状态」与「替用户提交四处裁决」：数据与裁决都走宿主半的同源路由，
 * 这里不判定任何项目状态、不直接读文件系统。
 *
 * 样式走组件内注入的 <style> 而不是逐处内联：DSH 宿主对 <button>/<select>
 * 有一套自己的表单控件规则，内联边框会被它盖住（表现为深色硬边），
 * 类名 + !important 才能稳定收口，也才能在 :hover/:focus-visible 上做区分。
 *
 * 长说明与 AC / P 卡片正文默认收成三行，各自的下箭头展开 / 收起；标题行与警告常显。
 */
window.__ModuleLoader__.load({
  id: 'dsh-project-manager-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'project-panel'
    /** 面板标题、会话头入口按钮与抽屉标题共用同一份名字。 */
    const PANEL_TITLE = '项目面板'
    /** 两个入口各自的注册 id：两个槽位都按 id 认条目，撞了会互相顶掉。 */
    const HEADER_ENTRY_ID = PANEL_ID + '-header'
    const DRAWER_ENTRY_ID = PANEL_ID + '-drawer'
    const NS = 'projectPanel'
    const API = '/manager-panel'
    const POLL_MS = 2000
    /** 提交裁决的等待上限：卡住的请求不能让按钮永远按不动。 */
    const SUBMIT_TIMEOUT_MS = 15000
    /** 全局扫描工作区的间隔：只为点亮一个提示点，不必跟面板一样 2 秒。 */
    const WORKSPACE_POLL_MS = 5000

    const CSS = `
      /* 抽屉里的控制区：标题由抽屉自己画，这里只放工作区 / 自检 / 刷新，不加分隔线。 */
      .pp-head{flex:0 0 auto;display:flex;align-items:center;gap:16px;padding:14px 0 12px}
      .pp-intro{margin:2px 0 0;font-size:12px;line-height:1.6;
        color:var(--dsw-alias-label-secondary,inherit)}
      .pp-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex-shrink:0}
      .pp-scroll{flex:1;min-height:0;overflow-y:auto;padding:16px 0 40px}
      /* 标准 / 活再多也各自成一小块可下滑的区域：不用一路拖到页面底部。 */
      .pp-scroll-box{max-height:36vh;overflow-y:auto;overscroll-behavior:contain;padding-right:6px}
      .pp-label{display:flex;align-items:center;gap:8px;font-size:12px;
        color:var(--dsw-alias-label-secondary,inherit)}
      .pp-picker{position:relative}
      .pp-select{display:inline-flex;align-items:center;gap:8px;font:inherit;font-size:12px;max-width:260px;cursor:pointer;
        padding:5px 14px;border-radius:999px !important;
        border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 50%,transparent) !important;
        background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit)}
      .pp-select:hover{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 38%,transparent) !important}
      .pp-select-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .pp-caret{width:0;height:0;border-left:4px solid transparent;border-right:4px solid transparent;border-top:5px solid currentColor;opacity:.55}
      .pp-menu{position:absolute;right:0;top:calc(100% + 6px);z-index:30;min-width:220px;max-width:360px;max-height:320px;overflow:auto;
        padding:6px;border-radius:12px;background:var(--dsw-alias-bg-overlay,#fff);
        border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 55%,transparent);
        box-shadow:0 10px 28px rgba(0,0,0,.16)}
      .pp-menu-item{display:flex;align-items:center;gap:8px;width:100%;text-align:left;font:inherit;font-size:12px;cursor:pointer;
        padding:7px 10px;border:none !important;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary,inherit)}
      .pp-menu-text{flex:1;min-width:0}
      .pp-menu-title{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .pp-menu-item:hover{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 8%,transparent)}
      .pp-menu-item.is-active{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 14%,transparent)}
      .pp-menu-path{display:block;margin-top:2px;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
        color:var(--dsw-alias-label-secondary,inherit)}
      .pp-select:focus,.pp-btn:focus,.pp-row:focus,.pp-menu-item:focus{outline:none}
      .pp-select:focus-visible,.pp-btn:focus-visible,.pp-menu-item:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 55%,transparent);outline-offset:2px}
      .pp-btn{font:inherit;font-size:12px;cursor:pointer;padding:4px 12px;border-radius:999px !important;
        border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 55%,transparent) !important;
        background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit)}
      .pp-btn:hover{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 40%,transparent) !important}
      .pp-btn:disabled{opacity:.55;cursor:default}
      .pp-btn-primary{color:#fff;border-color:transparent !important;
        background:var(--dsw-alias-brand-primary,#4d6bfe)}
      .pp-btn-danger{color:var(--dsw-alias-state-error-primary,#c0392b)}
      .pp-body{display:flex;align-items:flex-start;gap:24px;max-width:1080px}
      .pp-list{width:240px;flex-shrink:0}
      .pp-detail{flex:1;min-width:0}
      .pp-row{display:flex;align-items:center;gap:8px;width:100%;text-align:left;font:inherit;cursor:pointer;
        padding:8px 12px;margin-bottom:6px;border-radius:10px;
        border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 55%,transparent) !important;
        background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit);
        transition:border-color .12s ease,background .12s ease}
      .pp-row-text{flex:1;min-width:0}
      .pp-row-badge{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;font-size:11px;
        white-space:nowrap;color:var(--dsw-alias-state-warn-primary,#b45309)}
      /* 提示点共用一套几何：列表行与工作区下拉上的点长得一样。 */
      .pp-row-dot,.pp-ws-dot{display:inline-block;width:6px;height:6px;border-radius:50%}
      .pp-row-dot{background:currentColor}
      .pp-row:hover{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 40%,transparent) !important}
      .pp-row.is-active{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 70%,transparent) !important;
        background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 7%,var(--dsw-alias-bg-layer-1,transparent))}
      .pp-row:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 45%,transparent);outline-offset:2px}
      .pp-row-name{font-size:13px;font-weight:600}
      .pp-row-meta{margin-top:2px;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
      .pp-card{border-radius:10px;padding:12px 14px;margin-bottom:10px;
        border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 55%,transparent);
        background:var(--dsw-alias-bg-layer-1,transparent)}
      .pp-card.pp-gate{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 55%,transparent)}
      .pp-line{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
      .pp-name{font-size:14px;font-weight:600}
      .pp-meta{font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
      .pp-text{margin:6px 0 0;font-size:13px;line-height:1.7;white-space:pre-wrap}
      /* 说明文字默认收成三行，超出时用各自的「展开全文 ▾」展开；验收依据不经过这层。 */
      .pp-note-clamp{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
      .pp-note-toggle{display:inline-flex;align-items:center;gap:4px;margin-top:2px;padding:1px 0;
        font:inherit;font-size:12px;cursor:pointer;border:none !important;background:transparent !important;
        color:var(--dsw-alias-brand-primary,#4d6bfe)}
      .pp-note-toggle:hover{text-decoration:underline}
      .pp-note-toggle:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 55%,transparent);outline-offset:2px;border-radius:4px}
      .pp-note-caret{width:0;height:0;border-left:4px solid transparent;border-right:4px solid transparent;border-top:5px solid currentColor;opacity:.7;transition:transform .15s ease}
      .pp-note-toggle[aria-expanded="true"] .pp-note-caret{transform:rotate(180deg)}
      /* AC / P 卡片的正文块：标题行在外，整块内容默认只露三行（首行上边距 + 3 行 × 1.6）。 */
      .pp-fold-body{max-height:calc(3 * 1.6em + 4px);overflow:hidden;font-size:12px;line-height:1.6}
      .pp-fold-body.is-open{max-height:none;overflow:visible}
      .pp-problem{margin:4px 0 0;font-size:12px;line-height:1.6;white-space:pre-wrap;
        color:var(--dsw-alias-state-error-primary,#c0392b)}
      .pp-warn{margin:4px 0 0;font-size:12px;line-height:1.6;white-space:pre-wrap;
        color:var(--dsw-alias-state-warn-primary,#a86400)}
      .pp-quiet{margin:0;font-size:13px;color:var(--dsw-alias-label-secondary,inherit)}
      .pp-section{margin:20px 0 8px;font-size:13px;font-weight:600;
        color:var(--dsw-alias-label-secondary,inherit)}
      .pp-evidence{margin:6px 0 0;padding-left:10px;font-size:12px;line-height:1.6;white-space:pre-wrap;
        color:var(--dsw-alias-label-secondary,inherit);
        border-left:2px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 70%,transparent)}
      .pp-review-box{margin-top:8px}
      .pp-review{margin:4px 0 0;padding-left:10px;font-size:12px;line-height:1.6;white-space:pre-wrap;
        color:var(--dsw-alias-label-secondary,inherit);
        border-left:2px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 45%,transparent)}
      .pp-checkviews{margin-top:6px;display:flex;flex-direction:column;gap:8px}
      .pp-checkview{padding-left:10px;
        border-left:2px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 60%,transparent)}
      .pp-checkview-head{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,inherit)}
      .pp-checkview-head.is-failed{color:var(--dsw-alias-state-error-primary,#c0392b)}
      .pp-checkview .pp-meta{margin-top:2px;white-space:pre-wrap}
      .pp-actions{display:flex;align-items:center;gap:8px;margin-top:10px}
      .pp-reason{width:100%;box-sizing:border-box;margin-top:8px;padding:8px 10px;border-radius:8px;
        font:inherit;font-size:12px;resize:vertical;min-height:56px;
        color:var(--dsw-alias-label-primary,inherit);
        background:var(--dsw-alias-bg-layer-2,transparent);
        border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 55%,transparent) !important}
      .pp-reason:focus{outline:none;border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 55%,transparent) !important}
      .pp-result{margin-top:8px;font-size:12px;line-height:1.6}
      .pp-ws-dot{margin-left:auto;flex:0 0 auto;vertical-align:middle;
        background:var(--dsw-alias-state-warn-primary,#d97706)}
      .pp-candidates{display:flex;flex-direction:column;gap:8px;margin-top:10px}
      .pp-candidates .pp-line{align-items:center;justify-content:space-between;gap:8px;
        padding:6px 0;border-top:1px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 45%,transparent)}
      .pp-candidates .pp-line:first-child{padding-top:0;border-top:none}
      .pp-embed details > summary{cursor:pointer}
      .pp-more{margin-top:20px}
      .pp-more-list{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
      .pp-confirm{margin-top:10px;padding:10px 12px;border-radius:10px;
        background:var(--dsw-alias-bg-layer-2,transparent);
        border:1px dashed color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 70%,transparent)}
      .pp-check{display:flex;align-items:baseline;gap:6px;margin-top:6px;font-size:12px;cursor:pointer;
        color:var(--dsw-alias-label-primary,inherit)}
      .pp-check input{margin:0;cursor:pointer}
      /* 面板里的「自检」抽屉（只读报告，0.5.0 就有）；不是 0.7.0 的右侧项目抽屉。
         同样从窗口标题栏下面开始，别让它的标题钻到原生按钮底下。 */
      .pp-drawer{position:fixed;top:var(--dsh-frame-chrome-top,0px);right:0;bottom:0;z-index:80;width:min(620px,100%);box-sizing:border-box;
        overflow:auto;padding:22px 24px 32px;background:var(--dsw-alias-bg-overlay,#fff);
        border-left:1px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 55%,transparent);
        box-shadow:-12px 0 32px rgba(0,0,0,.18)}
      .pp-drawer-head{display:flex;align-items:center;gap:12px}
      /* 抽屉的按钮放左边：右上角是窗口自己的按钮区，放那儿会被盖住。 */
      .pp-drawer-actions{display:flex;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap}
      .pp-doctor{margin:10px 0 0;padding:10px 12px;border-radius:8px;overflow-wrap:anywhere;white-space:pre-wrap;
        font:12px/1.7 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
        background:var(--dsw-alias-bg-layer-2,transparent);
        border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 45%,transparent)}
      /* ── 0.7.0：会话头入口按钮 + 右侧覆盖式抽屉 ─────────────── */
      /* 按钮：就是侧栏原来那个图标＋名字；透明底、无边框，只留很轻的 hover 底色。 */
      .pp-header-btn{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:12px;cursor:pointer;
        padding:4px 8px;border-radius:8px !important;border:none !important;background:transparent !important;
        color:var(--dsw-alias-label-secondary,inherit)}
      .pp-header-btn:hover{color:var(--dsw-alias-label-primary,inherit) !important;
        background:color-mix(in srgb,var(--dsw-alias-label-primary,currentColor) 8%,transparent) !important}
      .pp-header-btn.is-active{color:var(--dsw-alias-label-primary,inherit)}
      .pp-header-btn:focus{outline:none}
      .pp-header-btn:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 55%,transparent);outline-offset:2px}
      /* 整页浮层：portal 到 body，避开对话栏的层叠上下文；顶部从窗口标题栏下面开始，
         不试图盖住右上角的原生窗口按钮（它们不在网页层里）。 */
      .pp-overlay{position:fixed;top:var(--dsh-frame-chrome-top,0px);right:0;bottom:0;left:0;z-index:1000;
        display:flex;justify-content:flex-end;pointer-events:none}
      /* 点外面收起：遮罩是透明的，只负责接住点击，不画一层颜色。 */
      .pp-overlay-scrim{position:absolute;inset:0;pointer-events:auto;background:transparent}
      /* 抽屉自己排版：贴右边、满高、内部滚动；背景用页面底色，不加白底与左侧分隔线。 */
      .pp-drawer-panel{position:relative;width:min(720px,92vw);height:100%;display:flex;flex-direction:column;
        overflow:hidden;pointer-events:auto;background:var(--dsw-alias-bg-base,transparent);
        box-shadow:-10px 0 30px rgba(0,0,0,.10);animation:pp-slide-in .18s ease-out}
      @keyframes pp-slide-in{from{transform:translateX(100%)}to{transform:translateX(0)}}
      @media (prefers-reduced-motion:reduce){.pp-drawer-panel{animation:none}}
      /* 抽屉自己的标题行：只有标题、说明与关闭，不另画白底和分隔线。 */
      .pp-panel-head{flex:0 0 auto;display:flex;align-items:flex-start;gap:12px;padding:16px 24px 8px}
      .pp-panel-title{flex:1;min-width:0}
      .pp-panel-head .pp-section{margin:0;font-size:15px;font-weight:600;
        color:var(--dsw-alias-label-primary,inherit)}
      .pp-panel-head .pp-warn{margin:2px 0 0;font-size:12px}
      .pp-panel-body{flex:1;min-height:0;display:flex;overflow:hidden;padding:0 24px 0}
      /* 抽屉里的面板只画内容：整页容器由抽屉顶替，标题条也不重复画。 */
      .pp-embed{height:100%;min-height:0;width:100%;display:flex;flex-direction:column;box-sizing:border-box;
        color:var(--dsw-alias-label-primary,inherit);font:inherit}
      /* 窄窗口：抽屉里上下排，别让 240px 的列表把详情挤成一条缝。 */
      @media (max-width:560px){.pp-embed .pp-body{flex-direction:column}.pp-embed .pp-list{width:100%}}
    `

    /**
     * 「有没有东西在等用户」的共享状态：侧栏提示点与工作区下拉都读它。
     *
     * 它不能只靠面板详情来喂 —— 面板没打开时根本没有轮询，提示点会停在旧值。
     * 所以侧栏图标（它一直挂载）起一个全局扫描：把每个工作区的项目列表读一遍，
     * 只看每行的 `waiting` 标记（宿主算好的「裁决非空」）。
     */
    const waitingStore = { any: false, byPath: {}, listeners: new Set(), refresh: null }

    function sameWaiting(left, right) {
      const keys = Object.keys(left)
      if (keys.length !== Object.keys(right).length) return false
      return keys.every(function (key) {
        return left[key] === right[key]
      })
    }

    function anyWaiting(byPath) {
      return Object.keys(byPath).some(function (path) {
        return byPath[path] === true
      })
    }

    function publishWaiting(byPath) {
      const any = anyWaiting(byPath)
      if (waitingStore.any === any && sameWaiting(waitingStore.byPath, byPath)) return
      waitingStore.any = any
      waitingStore.byPath = byPath
      waitingStore.listeners.forEach(function (listener) {
        listener()
      })
    }

    /**
     * 订阅一个模块级 store：状态放在模块层（两个入口注册在不同槽位、各自挂载，
     * 只能用模块层串起来），组件只负责把最新快照画出来。`read` 现取现读，不缓存旧值。
     */
    function useStoreSnapshot(store, read) {
      const [snapshot, setSnapshot] = React.useState(read)
      React.useEffect(function () {
        const listener = function () {
          setSnapshot(read())
        }
        store.listeners.add(listener)
        listener()
        return function () {
          store.listeners.delete(listener)
        }
      }, [])
      return snapshot
    }

    function useWaiting() {
      return useStoreSnapshot(waitingStore, function () {
        return { any: waitingStore.any, byPath: waitingStore.byPath }
      })
    }

    /**
     * 右侧抽屉开不开：会话头按钮与抽屉组件共存于模块级的这一份状态。
     * 用 React 状态串不起来两个独立挂载的槽位 —— 只有这里能保证是同一个开关。
     */
    const drawerStore = { open: false, listeners: new Set() }

    function drawerOpen() {
      return drawerStore.open
    }

    function setDrawerOpen(open) {
      if (drawerStore.open === open) return
      drawerStore.open = open
      drawerStore.listeners.forEach(function (listener) {
        listener()
      })
    }

    function closeDrawer() {
      setDrawerOpen(false)
    }

    function toggleDrawer() {
      setDrawerOpen(!drawerStore.open)
    }

    /** Esc 收起：判定抽成纯函数，组件与测试走同一条路。 */
    function drawerKeyDown(event) {
      if (!event || event.key !== 'Escape') return false
      closeDrawer()
      return true
    }

    function useDrawerOpen() {
      return useStoreSnapshot(drawerStore, drawerOpen)
    }

    /** 一个工作区的项目列表里，有没有行在等用户（宿主已经在行上算了 waiting）。 */
    function hasWaiting(payload) {
      const items = (payload && payload.projects) || []
      return items.some(function (item) {
        return item && item.ok === true && item.waiting === true
      })
    }

    /** 要扫描哪些工作区：按路径去重、去掉空值。 */
    function scanPlan(workspaces) {
      const paths = (workspaces || []).map(function (item) {
        return item && item.path
      })
      return paths.filter(function (path, index, all) {
        return typeof path === 'string' && path !== '' && all.indexOf(path) === index
      })
    }

    /** 全局扫描要读哪些工作区：图标可能拿不到工作区列表，所以记住上次见过的。 */
    const WORKSPACES_KEY = 'dsh-project-manager:workspaces'

    function rememberWorkspaces(workspaces) {
      const paths = scanPlan(workspaces)
      if (paths.length === 0) return
      try {
        window.localStorage.setItem(WORKSPACES_KEY, JSON.stringify(paths))
      } catch {
        // 隐私模式、配额满：记不住就算了，下次打开面板再学一遍。
      }
    }

    function recallWorkspaces() {
      try {
        const raw = window.localStorage.getItem(WORKSPACES_KEY)
        const parsed = raw ? JSON.parse(raw) : []
        return Array.isArray(parsed)
          ? parsed.filter(function (path) {
              return typeof path === 'string' && path !== ''
            })
          : []
      } catch {
        return []
      }
    }

    /** 宿主回的「哪些工作区在等」→ byPath。答不了（或形状不对）返回 null，交给退路。 */
    function awaitingByPath(payload) {
      if (!payload || payload.ok !== true || payload.unsupported === true) return null
      if (!Array.isArray(payload.workspaces)) return null
      const next = {}
      payload.workspaces.forEach(function (item) {
        if (!item || typeof item.path !== 'string' || item.path === '') return
        next[item.path] = item.waiting === true
      })
      return next
    }

    /**
     * 全局扫描：每 WORKSPACE_POLL_MS 问一次宿主「哪些工作区在等用户」。
     * 宿主没这条路由时，退回按已知工作区逐个读项目列表。
     * 读失败时保留上一次的判断 —— 一次网络抖动不该把提示点闪掉。
     */
    function startWaitingWatch(getPaths) {
      let stopped = false
      let running = false
      let lastReport = ''
      beacon('watch-start', { paths: String(getPaths().length) })
      /** 退路：没有 /awaiting（老宿主）时，按已知工作区逐个读。 */
      function scanPerWorkspace() {
        // 每轮都重读一次：面板打开后会把新工作区记进 localStorage，
        // 这里要是抱着 apply 那一刻的清单，新工作区永远扫不到。
        const paths = getPaths()
        const next = Object.assign({}, waitingStore.byPath)
        const step = function (index) {
          if (stopped) {
            running = false
            return
          }
          if (index >= paths.length) {
            running = false
            beacon('scan-fallback', { paths: String(paths.length) })
            publishWaiting(next)
            return
          }
          const path = paths[index]
          requestJson(API + '/projects?workspace=' + encodeURIComponent(path), {
            headers: { accept: 'application/json' },
          })
            .then(function (payload) {
              next[path] = hasWaiting(payload)
            })
            .catch(function () {
              // 读不到就保留上一次的判断，不把点灭掉。
            })
            .then(function () {
              step(index + 1)
            })
        }
        step(0)
      }

      function scan() {
        if (running || stopped) return
        running = true
        requestJson(API + '/awaiting', { headers: { accept: 'application/json' } })
          .then(function (payload) {
            if (stopped) {
              running = false
              return
            }
            const byPath = awaitingByPath(payload)
            // 宿主答不了，或者它说一个工作区都没有（可能是刚启动）：
            // 只要我们自己知道路径就亲自去看一眼。
            if (byPath === null || (Object.keys(byPath).length === 0 && getPaths().length > 0)) {
              beacon('scan', { result: byPath === null ? 'unsupported' : 'empty' })
              // 退路跑完自己会置 running=false —— 别在这里先放开，
              // 否则 5 秒的定时器能跟它重叠。
              scanPerWorkspace()
              return
            }
            const waiting = Object.keys(byPath).filter(function (path) {
              return byPath[path] === true
            })
            // 只在结论变化时上报：每 5 秒一条会把自检日志刷满，也白花一次请求。
            const summary = waiting.join(',') + '|' + Object.keys(byPath).length
            if (summary !== lastReport) {
              lastReport = summary
              beacon('scan', { result: 'ok', waiting: String(waiting.length), total: String(Object.keys(byPath).length) })
            }
            publishWaiting(byPath)
            running = false
          })
          .catch(function (error) {
            beacon('scan-failed', { message: messageOf(error).slice(0, 80) })
            if (stopped) {
              running = false
              return
            }
            scanPerWorkspace()
          })
      }

      scan()
      const timer = setInterval(scan, WORKSPACE_POLL_MS)
      function onFocus() {
        scan()
      }
      window.addEventListener('focus', onFocus)
      return {
        /** 面板提交完裁决后可以立刻催一次，不必等下一个 5 秒。 */
        refresh: scan,
        stop: function () {
          stopped = true
          clearInterval(timer)
          window.removeEventListener('focus', onFocus)
        },
      }
    }

    /** 马上重扫一次（面板提交完裁决后调用）。没有在跑的扫描器时什么都不做。 */
    function refreshWaiting() {
      if (typeof waitingStore.refresh === 'function') waitingStore.refresh()
    }

    /**
     * 读 JSON：空响应或非 JSON 时给出能看懂的话，而不是把 Response.json() 的
     * 原始报错（Unexpected end of JSON input）直接甩给用户。
     */
    async function requestJson(url, options) {
      const response = await fetch(url, options)
      const text = await response.text()
      if (text.trim() === '') {
        throw new Error(
          '服务返回了空响应（HTTP ' +
            response.status +
            '）：面板路由可能还没注册 —— 到 Plugins 页把插件关掉再打开，或重载后刷新页面',
        )
      }
      try {
        return JSON.parse(text)
      } catch (error) {
        throw new Error('服务返回的不是 JSON（HTTP ' + response.status + '）：' + text.slice(0, 120))
      }
    }

    function messageOf(error) {
      if (error && typeof error.message === 'string') return error.message
      return String(error)
    }

    /** 自检上报：只在排查「提示点不亮」这类只在浏览器里发生的问题时用，失败就当没发生。 */
    function beacon(event, detail) {
      try {
        const query = new URLSearchParams(Object.assign({ event: event }, detail || {}))
        fetch(API + '/diag?' + query.toString(), {
          headers: { accept: 'application/json' },
        }).catch(function () {})
      } catch (error) {
        // 上报失败不影响任何功能
      }
    }

    function newestFirst(items) {
      return items.slice().sort(function (left, right) {
        const a = left.updatedAt || ''
        const b = right.updatedAt || ''
        if (a === b) return 0
        return a < b ? 1 : -1
      })
    }

    /**
     * 当前会话：主视图还留着的那一个。根作用域拿不到 sessionId，
     * 只能按「这个会话还被主视图 retain 着」从会话列表里找。
     */
    function mainSessionId(state) {
      const byId = (state && state.byId) || {}
      const row = Object.values(byId).find(function (item) {
        return item && item.retainedBy && (item.retainedBy.mainView ?? 0) > 0
      })
      return row ? row.id : null
    }

    /** 这个会话排在哪个工作区：认不出来返回 null，交给「最近有活动」的退路。 */
    function sessionWorkspacePath(state, sessionId) {
      if (sessionId === null || sessionId === undefined) return null
      const items = (state && state.items) || []
      const found = items.find(function (item) {
        return item && Array.isArray(item.sessionIds) && item.sessionIds.indexOf(sessionId) !== -1
      })
      return found ? found.path : null
    }

    /**
     * 抽屉首次打开时默认选哪个工作区：当前会话所在的那个。
     * 认不出来（或它已经不在列表里）返回 null，由面板退回「最近有活动」。
     */
    function defaultWorkspacePath(workspaces, currentPath) {
      if (typeof currentPath !== 'string' || currentPath === '') return null
      const found = (workspaces || []).find(function (item) {
        return item && item.path === currentPath
      })
      return found ? found.path : null
    }

    function formatTime(value) {
      if (!value) return '—'
      try {
        return new Date(value).toLocaleString()
      } catch (error) {
        return value
      }
    }

    function evidenceLines(evidence) {
      if (!evidence || evidence.length === 0) return null
      return h(
        'div',
        null,
        evidence.map(function (text, index) {
          return h('p', { key: index, className: 'pp-evidence' }, text)
        }),
      )
    }

    /**
     * 检查声明的排版：每条一行「证明了什么：…」，旧检查的缺声明标记照原样画。
     * 面板标准区、计划批准卡与单独批准确认共用这一份，不各写一套说法。
     */
    function claimNodes(claims, style) {
      return (claims || []).map(function (claim) {
        return h(
          'div',
          {
            key: claim.key || claim.label,
            className: claim.missing ? 'pp-meta pp-warn' : 'pp-meta',
            style: style || undefined,
          },
          claim.label + '：' + claim.text,
        )
      })
    }

    /**
     * 说明文字的固定视图：折叠时带「展开全文 ▾」，展开时带「收起 ▴」。
     * 不负责判断要不要折叠 —— 组件量过高度才把 overflowing 传进来；
     * 这里也把全文留在 DOM 里（屏读器能看到），只是视觉上夹到三行。
     */
    function noteView(view) {
      const open = view.open === true
      const overflowing = view.overflowing === true
      const text = view.text == null ? '' : String(view.text)
      return h(
        React.Fragment,
        null,
        h(
          'p',
          {
            ref: view.textRef || undefined,
            className: (view.className || 'pp-text') + (open ? '' : ' pp-note-clamp'),
            style: view.style || undefined,
          },
          text,
        ),
        overflowing
          ? h(
              'button',
              {
                type: 'button',
                className: 'pp-note-toggle',
                'aria-expanded': open,
                title: open ? '收起这段说明' : '展开这段说明的全文',
                onClick: view.onToggle,
              },
              open ? '收起' : '展开全文',
              h('span', { className: 'pp-note-caret', 'aria-hidden': true }),
            )
          : null,
      )
    }

    /**
     * 共用的「有没有被夹住」测量：收起时 scrollHeight > clientHeight 才算溢出。
     * 展开着时先保留上次结论，这样「收起」一直留到人点它，收起后再重新量。
     */
    function useFoldOverflow(open, measureKey) {
      const ref = React.useRef(null)
      // ResizeObserver 的回调可能在「展开」后的那次布局后才到，旧闭包里的 open 仍是 false；
      // 用 ref 认当前真实状态，展开期间不重新量，否则会把 overflowing 误改成 false、按钮消失。
      const openRef = React.useRef(open)
      openRef.current = open
      const [overflowing, setOverflowing] = React.useState(false)

      React.useEffect(
        function () {
          const node = ref.current
          if (!node || open) return undefined
          function measure() {
            if (openRef.current) return
            const over = node.scrollHeight > node.clientHeight + 1
            setOverflowing(function (value) {
              return value === over ? value : over
            })
          }
          measure()
          if (typeof ResizeObserver === 'function') {
            const observer = new ResizeObserver(measure)
            observer.observe(node)
            return function () {
              observer.disconnect()
            }
          }
          if (typeof window.addEventListener === 'function') {
            window.addEventListener('resize', measure)
            return function () {
              window.removeEventListener('resize', measure)
            }
          }
          return undefined
        },
        [open, measureKey],
      )

      return { ref: ref, overflowing: overflowing }
    }

    /**
     * 说明性文字（项目目标、区块导语、裁决卡 / 更多操作的说明）的折叠组件。
     * 只排一段文字，用 line-clamp 夹三行；AC/P 卡片正文走下面的块级组件。
     */
    function CollapsibleNote(props) {
      const text = props.children == null ? '' : String(props.children)
      const [open, setOpen] = React.useState(false)
      const measured = useFoldOverflow(open, text)

      return noteView({
        text: text,
        textRef: measured.ref,
        className: props.className,
        style: props.style,
        open: open,
        overflowing: measured.overflowing,
        onToggle: function () {
          setOpen(function (value) {
            return !value
          })
        },
      })
    }

    /** 块级折叠的固定视图：正文在 pp-fold-body 里，同一个下箭头按钮由调用方决定标题行。 */
    function blockView(view) {
      const open = view.open === true
      const overflowing = view.overflowing === true
      return h(
        React.Fragment,
        null,
        h(
          'div',
          {
            ref: view.blockRef || undefined,
            className: 'pp-fold-body' + (open ? ' is-open' : ''),
          },
          view.children,
        ),
        overflowing
          ? h(
              'button',
              {
                type: 'button',
                className: 'pp-note-toggle',
                'aria-expanded': open,
                title: open ? '收起这张卡片的内容' : '展开这张卡片的全部内容',
                onClick: view.onToggle,
              },
              open ? '收起' : '展开全文',
              h('span', { className: 'pp-note-caret', 'aria-hidden': true }),
            )
          : null,
      )
    }

    /**
     * AC 正文 / 怎么核对 / 检查声明，或 P 的证据 / 最近检查 / 审查：整块默认只露三行。
     * 标题行与警告留在调用方折叠体之外，始终看得见。
     */
    function CollapsibleBlock(props) {
      const [open, setOpen] = React.useState(false)
      const measured = useFoldOverflow(open, props.measureKey)
      return blockView({
        children: props.children,
        blockRef: measured.ref,
        open: open,
        overflowing: measured.overflowing,
        onToggle: function () {
          setOpen(function (value) {
            return !value
          })
        },
      })
    }

    /**
     * 检查结果 + 当时声明快照：部分卡片、确认卡与收尾卡共用这一份。
     *
     * 宿主已经把「通过 / 不通过 / 待确认」与相应说法算好（checkResultView）：
     * 不通过时标签是「当时打算证明什么」，并写明本次没有证明它；旧记录标旧。
     * 浏览器这边不重新判断，也不把没证明的写成已证明。
     */
    function checkViewNodes(views, style) {
      if (!views || views.length === 0) return null
      return h(
        'div',
        { className: 'pp-checkviews', style: style || undefined },
        views.map(function (item) {
          return h(
            'div',
            { key: item.id, className: 'pp-checkview' },
            h(
              'div',
              {
                className: 'pp-checkview-head' + (item.state === 'failed' ? ' is-failed' : ''),
              },
              item.id + '　' + item.stateLabel,
            ),
            h('div', { className: 'pp-meta' }, item.note),
            claimNodes(item.claims, { marginLeft: 12 }),
            item.detail
              ? h('div', { className: 'pp-meta' }, '明细：' + item.detail)
              : null,
          )
        }),
      )
    }

    /** 子对话三段审查的轴：与 lib/records.js 的 REVIEW_AXES 同一份顺序。 */
    const REVIEW_AXES = [
      { key: 'architecture', label: '架构' },
      { key: 'standards', label: '标准' },
      { key: 'spec', label: '规格' },
    ]

    /**
     * 最近一条记录的三段审查。只记录、不参与验收，所以有内容才画；
     * 三轴全空（老记录）时什么都不显示，不留一个空盒子。
     */
    function reviewLines(review) {
      if (!review) return null
      const rows = []
      REVIEW_AXES.forEach(function (axis) {
        const items = review[axis.key] || []
        items.forEach(function (text, index) {
          rows.push(
            h(
              'p',
              { key: axis.key + '-' + index, className: 'pp-review' },
              axis.label + '：' + text,
            ),
          )
        })
      })
      if (rows.length === 0) return null
      return h(
        'div',
        { className: 'pp-review-box' },
        h('div', { className: 'pp-meta' }, '审查（最近一次，只记录、不参与验收）'),
        rows,
      )
    }

    // ── 大白话 ──────────────────────────────────────────────
    // 面板的按钮名、确认提示、错误提示一律用日常话；必须出现行话时，紧跟一句
    // 人话解释。宿主原文一个字不改，只在后面补一行「人话：…」—— 命令回话与
    // 面板看到的仍是同一段原文（见 ADR-0009 第 6 条）。

    /** 行话 → 一句人话。同一个词只解释一次；没有行话就不硬塞解释。 */
    const PLAIN_HINTS = [
      [/契约/, '「契约」是说好谁也不许改的文件（测试、脚本这些，用来核对结果）。'],
      [/指纹/, '「指纹」是插件记下的文件当时长什么样；内容一变就对不上。'],
      [/验收标准/, '「验收标准」就是你们说好的「怎样算做完」。'],
      [/迁移|旧格式/, '「迁移」就是把旧版插件留下的项目文件换成新版能读能动的写法。'],
      [/在飞|断在半路/, '「在飞」是已经交给子对话、还没回报的活。'],
      [/越界/, '「越界」是动了计划里没写过的文件。'],
      [/武装/, '「武装」是先在对话里敲过一次 /manager。'],
      [/判断型/, '「判断型」是只能靠你亲眼看、没有命令能自动核对的标准。'],
    ]

    /**
     * 宿主原话 + 一行人话解释。原文一个字不改，解释另起一行；
     * 没有行话时原样返回（不替用户脑补）。
     */
    function plainProblem(text) {
      const raw = String(text || '')
      const hints = []
      PLAIN_HINTS.forEach(function (entry) {
        if (entry[0].test(raw) && hints.indexOf(entry[1]) < 0) hints.push(entry[1])
      })
      if (hints.length === 0) return raw
      return raw + '\n人话：' + hints.join('')
    }

    // ── 详情页「更多操作」：五个维护动作 ─────────────────────────
    // 动作名、理由要求与确认文案写在这里；按钮名与确认提示用大白话，
    // 真正的命令名放在按钮的悬停提示里（会用命令的人找得到，不用的人不受干扰）。
    // 前置条件**不在这里重算** —— 状态机是唯一的判定者，失败时把它的原文显示出来。

    const MORE_ACTIONS = [
      {
        action: 'abandonProject',
        command: 'abandon',
        label: '放弃这个项目',
        danger: true,
        requiresReason: true,
        reasonPlaceholder: '为什么停下来？（必填，一句话就行）',
        confirm:
          '放弃以后，这个项目只会留下给人看，别的什么都不会再动，文件也不会删。想接着做，得换个新名字重新开一个项目。',
        confirmLabel: '确定放弃',
      },
      {
        action: 'reopenCriteria',
        command: 'criteria',
        label: '重读「怎样算做完」',
        confirm:
          '如果你刚手动改过「怎样算做完」那份清单，点这里让插件重新读一遍。读完之后，原来批准过的计划不算数了，要重新批准一次才能接着做。',
        confirmLabel: '确定重读',
      },
      {
        action: 'reopenContract',
        command: 'contract',
        label: '重新登记「不许改的文件」',
        confirm:
          '「不许改的文件」是说好谁也不许动的文件：测试、脚本这些，用来核对结果。你确实改过它们之后，点这里让插件把新的内容记下来。之后要重新批准一次计划才能接着做。',
        confirmLabel: '确定重新登记',
      },
      {
        action: 'approveCriteria',
        command: 'approve-criteria',
        label: '只批准某条的核对方法',
        needsIds: true,
        confirm:
          '「核对方法」是一条「怎样算做完」具体怎么验：跑什么命令、看哪个文件、还是你亲眼看。只改了核对方法、说法没变时，勾上那几条批准就行，整份计划不用重批。每条要批准的声明也会列在下面，批准 = 连它一起收下。',
        confirmLabel: '确定批准勾选的',
      },
      {
        action: 'migrateProject',
        command: 'migrate',
        label: '把老项目升级成新版',
        confirm:
          '这个项目是旧版插件建的，新版只能看、不能动。升级会先把整个项目复制一份到 backup-v1 文件夹当备份，再改写里面的文件。升级完要重新交一次计划。',
        confirmLabel: '确定升级',
      },
    ]

    /** 五个维护动作的规格（每次给新对象：调用方改它不会污染下一份视图）。 */
    function moreActions() {
      return MORE_ACTIONS.map(function (action) {
        return Object.assign({}, action)
      })
    }

    /** 待批准的检查编号：勾选框只从宿主给的数据里取，不自己判「该不该待批准」。 */
    function pendingCriteriaIds(detail) {
      const criteria = (detail && detail.criteria) || []
      return criteria
        .filter(function (item) {
          return item && item.pendingApproval === true
        })
        .map(function (item) {
          return item.id
        })
    }

    /** 维护动作的回执只属于提交时的那个动作：换了动作就不该继续挂在页面上。 */
    function moreResultOf(result, action) {
      if (!result || result.key !== 'more:' + action) return null
      return result
    }

    /**
     * 二次确认块：危险动作的确认、理由输入与 AC 勾选都只是**画**。
     * 显示哪一块由规格决定（要不要理由、要不要勾选）；「确认」按钮的禁用只表达
     * 「这次表单还没填完」—— 真正的拒绝仍由宿主给（见 ADR-0009「不在前端重算前置条件」）。
     */
    function moreConfirmView(view) {
      const spec = view.spec
      const pending = view.pending || []
      const picked = view.picked || []
      const busy = view.busy === true
      const result = view.result || null
      const texts = {}
      const claimsById = {}
      const missingClaims =
        (((view.detail || {}).project || {}).missingClaims) || []
      ;((view.detail && view.detail.criteria) || []).forEach(function (item) {
        if (item && item.id) {
          texts[item.id] = item.text || ''
          claimsById[item.id] = item.claims || []
        }
      })

      const disabled =
        busy ||
        (spec.requiresReason === true && String(view.reason || '').trim() === '') ||
        (spec.needsIds === true && picked.length === 0)

      return h(
        'div',
        { className: 'pp-confirm' },
        h(CollapsibleNote, { key: spec.action || 'confirm', className: 'pp-text' }, spec.confirm),
        spec.needsIds === true
          ? h(
              'div',
              null,
              pending.length === 0
                ? h('p', { className: 'pp-quiet' },
                    missingClaims.length > 0
                      ? '这些旧检查还缺声明，暂时没有能批准的：' + missingClaims.join('、') +
                        '。先补写「证明了什么 / 没证明什么 / 请你看什么」；计划待批准时补写后直接批准计划，计划已批准过的再回来逐条批准；缺声明的条目不能被批准。'
                      : '现在没有要重新批准的核对方法。')
                : h(
                    'div',
                    null,
                    h('p', { className: 'pp-meta' }, '勾选要批准的编号（可以多选）：'),
                    pending.map(function (id) {
                      return h(
                        'div',
                        { key: id, className: 'pp-check' },
                        h(
                          'label',
                          null,
                          h('input', {
                            type: 'checkbox',
                            checked: picked.indexOf(id) >= 0,
                            onChange: function () {
                              view.onToggle(id)
                            },
                          }),
                          id + (texts[id] ? '　' + texts[id] : ''),
                        ),
                        // 单独批准前先摊开准备批准的新声明：不是盲批一个编号。
                        claimNodes(claimsById[id], { marginLeft: 22 }),
                      )
                    }),
                  ),
            )
          : null,
        spec.requiresReason === true
          ? h('textarea', {
              className: 'pp-reason',
              placeholder: spec.reasonPlaceholder || '理由（必填）',
              value: view.reason || '',
              onChange: function (event) {
                view.onReason(event.target.value)
              },
            })
          : null,
        result
          ? h(
              'p',
              { className: result.ok ? 'pp-result' : 'pp-result pp-problem' },
              result.ok ? result.text : plainProblem(result.problem),
            )
          : null,
        h(
          'div',
          { className: 'pp-actions' },
          h(
            'button',
            {
              type: 'button',
              className: spec.danger === true ? 'pp-btn pp-btn-danger' : 'pp-btn pp-btn-primary',
              disabled: disabled,
              onClick: view.onConfirm,
            },
            busy ? '提交中…' : result && result.ok ? '已提交' : spec.confirmLabel,
          ),
          h(
            'button',
            { type: 'button', className: 'pp-btn', disabled: busy, onClick: view.onCancel },
            result && result.ok ? '关闭' : '取消',
          ),
        ),
      )
    }

    function DetailExtras(props) {
      const detail = props.detail || {}
      const [open, setOpen] = React.useState(null)
      const [reason, setReason] = React.useState('')
      const [picked, setPicked] = React.useState([])

      const actions = moreActions()
      const pending = pendingCriteriaIds(detail)
      const current =
        actions.filter(function (action) {
          return action.action === open
        })[0] || null
      const result = current ? moreResultOf(props.result, current.action) : null
      const busy = props.busy === true

      // 换项目时把确认块收起来：不给「A 的确认块对着 B 提交」留机会。
      const projectKey = detail.slug || ''
      React.useEffect(
        function () {
          setOpen(null)
          setReason('')
          setPicked([])
        },
        [projectKey],
      )

      function start(action) {
        setOpen(action)
        setReason('')
        setPicked([])
      }

      function stop() {
        setOpen(null)
        setReason('')
        setPicked([])
      }

      function toggle(id) {
        setPicked(function (list) {
          return list.indexOf(id) >= 0
            ? list.filter(function (item) {
                return item !== id
              })
            : list.concat(id)
        })
      }

      function confirm() {
        if (!current) return
        // 只有「单独批准检查」才带勾选名单：别的动作不往请求里塞一个空数组。
        const extra = { reason: reason.trim() }
        if (current.needsIds === true) extra.ids = picked.slice()
        props.submit({ action: current.action }, 'more:' + current.action, extra)
      }

      function confirmBlock(spec) {
        return moreConfirmView({
          spec: spec,
          detail: detail,
          pending: pending,
          reason: reason,
          picked: picked,
          busy: busy,
          result: result,
          onToggle: toggle,
          onReason: setReason,
          onConfirm: confirm,
          onCancel: stop,
        })
      }

      return h(
        'div',
        { className: 'pp-more' },
        h('h2', { className: 'pp-section' }, '更多操作'),
        h(
          CollapsibleNote,
          { className: 'pp-meta' },
          '这些事也能在对话里用 /manager 命令做（按钮上悬停能看到是哪条命令）。危险的动作会先问你一次；出错时先显示插件原话，再补一句人话解释。',
        ),
        h(
          'div',
          { className: 'pp-more-list' },
          actions.map(function (spec) {
            return h(
              'button',
              {
                key: spec.action,
                type: 'button',
                className: spec.danger === true ? 'pp-btn pp-btn-danger' : 'pp-btn',
                title: '对应命令：/manager ' + spec.command,
                'aria-expanded': spec.action === open,
                onClick: function () {
                  start(spec.action)
                },
              },
              spec.label,
            )
          }),
        ),
        current ? confirmBlock(current) : null,
      )
    }

    /** 自检的正文：宿主给的报告原样显示；读不出来就说清是哪一步。 */
    function doctorText(payload) {
      if (!payload) return ''
      if (payload.ok === true && typeof payload.text === 'string') return payload.text
      return plainProblem(payload.problem) || '自检读不出来'
    }

    function DoctorDrawer(props) {
      const state = props.state || { status: 'loading' }
      const loading = state.status === 'loading' || state.status === 'idle'
      const body =
        state.status === 'ready'
          ? h('pre', { className: 'pp-doctor' }, doctorText(state.payload))
          : state.status === 'error'
            ? h('p', { className: 'pp-problem' }, '自检没跑起来：' + plainProblem(state.problem))
            : h('p', { className: 'pp-quiet' }, '正在跑自检…')

      return h(
        'div',
        { className: 'pp-drawer', role: 'dialog', 'aria-label': '自检' },
        h(
          'div',
          { className: 'pp-drawer-head' },
          h('h2', { className: 'pp-section', style: { margin: 0 } }, '自检'),
        ),
        // 按钮放左边：抽屉贴着屏幕右边，右上角正是窗口按钮的位置。
        h(
          'div',
          { className: 'pp-drawer-actions' },
          h(
            'button',
            { type: 'button', className: 'pp-btn', disabled: loading, onClick: props.onRefresh },
            '重新自检',
          ),
          h('button', { type: 'button', className: 'pp-btn', onClick: props.onClose }, '关闭'),
        ),
        h(
          'p',
          { className: 'pp-meta', style: { marginTop: 10 } },
          '这一页只看不改，也不用先在对话里跑过 /manager。看到的内容和 /manager doctor 一样：插件版本、哪些功能能用、git 状态、装了哪些技能、当前设置。',
        ),
        body,
      )
    }

    /**
     * 会话头右侧的入口：侧栏原来那个图标（窗口＋等待点）＋「项目面板」。
     * 透明底、无边框；点一下开合右侧抽屉。
     */
    function PanelButton() {
      const open = useDrawerOpen()

      return h(
        'button',
        {
          type: 'button',
          className: open ? 'pp-header-btn is-active' : 'pp-header-btn',
          title: open ? '收起项目面板' : '打开项目面板',
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          onClick: toggleDrawer,
        },
        h(PanelIcon, { size: 16 }),
        PANEL_TITLE,
      )
    }

    /** 拿不到宿主注入的会话列表时（旧版本或测试）：当成认不出当前会话。 */
    function useNoSessionList() {
      return null
    }

    /**
     * 抽屉挂到 document.body 上：shell.overlay 自己的层只有 z-index 20，
     * 窄屏下右侧栏（70/71）会压住它；portal 出去才能真的盖在整页最上层。
     * 拿不到 react-dom 时退回就地渲染 —— 抽屉还能用，只是层级按槽位算。
     */
    let reactDomModule = null
    function portalToBody(node) {
      if (reactDomModule === null) {
        try {
          reactDomModule = require('react-dom') || {}
        } catch (error) {
          reactDomModule = {}
        }
      }
      if (typeof reactDomModule.createPortal !== 'function' || !document.body) return node
      return reactDomModule.createPortal(node, document.body)
    }

    /**
     * 右侧覆盖式抽屉：打开时才挂到 body 上。
     * 关闭按钮、点抽屉外的遮罩、Esc 都走同一个 closeDrawer —— 三条路一种行为。
     * 样式挂在这个外壳上（它一直在浮层槽里）：抽屉关着时，入口按钮也有样式。
     */
    function PanelDrawer(props) {
      const open = useDrawerOpen()
      const closeRef = React.useRef(null)

      // 当前会话所在的工作区：根作用域没有 sessionId，只能从会话列表里推。
      const useSessions = typeof props.useSessions === 'function' ? props.useSessions : useNoSessionList
      const sessionId = useSessions(mainSessionId)
      const currentPath = props.useWorkspaces(function (state) {
        return sessionWorkspacePath(state, sessionId)
      })

      // Esc 是全局的：焦点在抽屉里还是外面都收得起来。
      React.useEffect(
        function () {
          if (!open) return undefined
          function onKey(event) {
            drawerKeyDown(event)
          }
          document.addEventListener('keydown', onKey)
          return function () {
            document.removeEventListener('keydown', onKey)
          }
        },
        [open],
      )

      // 打开就把焦点给「关闭」：键盘用户不必先摸焦点在哪。
      React.useEffect(
        function () {
          if (open && closeRef.current && typeof closeRef.current.focus === 'function') {
            closeRef.current.focus()
          }
        },
        [open],
      )

      const style = h('style', { key: 'project-panel-style' }, CSS)
      if (!open) return style

      return h(
        React.Fragment,
        null,
        style,
        portalToBody(
          h(
            'div',
            { className: 'pp-overlay' },
            h('div', { className: 'pp-overlay-scrim', 'aria-hidden': true, onClick: closeDrawer }),
            h(
              'div',
              {
                className: 'pp-drawer-panel',
                role: 'dialog',
                'aria-modal': true,
                'aria-label': PANEL_TITLE,
              },
              h(
                'div',
                { className: 'pp-panel-head' },
                h(
                  'div',
                  { className: 'pp-panel-title' },
                  h('h2', { className: 'pp-section' }, PANEL_TITLE),
                  currentPath === null
                    ? h('p', { className: 'pp-warn' }, '没认出当前会话所在的工作区，先按最近有活动的那个排。')
                    : h(CollapsibleNote, { className: 'pp-intro' }, '项目做到哪一步、哪一步在等你，都摊在这里。检查由插件自己跑、结论由插件自己算 —— 这里只如实显示。'),
                ),
                h(
                  'button',
                  { type: 'button', className: 'pp-btn pp-drawer-close', ref: closeRef, onClick: closeDrawer },
                  '关闭',
                ),
              ),
              h(
                'div',
                { className: 'pp-panel-body' },
                // 同一份 Panel：内容与轮询照旧，工作区默认当前会话所在的那个。
                h(Panel, { useWorkspaces: props.useWorkspaces, defaultWorkspace: currentPath }),
              ),
            ),
          ),
        ),
      )
    }

    function renderCriteria(criteria, retiredCriteria, overallCheck, overallPending) {
      if (criteria.length === 0 && !overallCheck) {
        return h('p', { className: 'pp-quiet' }, '还没有说好「怎样算做完」。')
      }
      return h(
        'div',
        null,
        h('h2', { className: 'pp-section' }, '怎样算做完'),
        h(
          CollapsibleNote,
          { className: 'pp-meta', style: { marginBottom: 8 } },
          '你们说好的条件，一条一条列在下面（插件里管它叫「验收标准」）。每条检查下面的「证明了什么 / 没证明什么 / 请你看什么」是它的检查声明，由你随检查一起批准。',
        ),
        h(
          'div',
          { className: 'pp-scroll-box' },
          criteria.map(function (item) {
          const covering = item.covering.length > 0 ? item.covering.join('、') : '无'
          return h(
            'div',
            { key: item.id, className: 'pp-card' },
            h(
              'div',
              { className: 'pp-line' },
              h('span', { className: 'pp-name' }, item.id),
              h('span', { className: 'pp-meta' }, item.text),
            ),
            h(
              CollapsibleBlock,
              { measureKey: item.id },
              h(
                'div',
                { className: 'pp-meta', style: { marginTop: 4 } },
                '怎么核对：' + item.check + ' · 由哪块活来保证：' + covering,
              ),
              ...claimNodes(item.claims, { marginTop: 2 }),
            ),
            (item.claims || []).some(function (claim) {
              return claim && claim.missing === true
            })
              ? h('div', { className: 'pp-problem' }, '这条还是旧检查，没写检查声明：先补写「证明了什么 / 没证明什么 / 请你看什么」；计划待批准时补写后随计划一起批准，计划已批准过的用「只批准某条的核对方法」批准；补全并批准之前不能验收，也不能收尾。')
              : null,
            item.pendingApproval
              ? h('div', { className: 'pp-problem' }, '这条的核对方法刚改过，还没批准：现在活交不出去，也验不了。在下面「更多操作」里点「只批准某条的核对方法」批一下就行。')
              : null,
          )
          }),
          overallCheck
            ? h(
                'div',
                { key: 'overall-check', className: 'pp-card' },
                h(
                  'div',
                  { className: 'pp-line' },
                  h('span', { className: 'pp-name' }, '整体核对'),
                  h('span', { className: 'pp-meta' }, '项目级命令检查，不占 AC 编号'),
                ),
                h(
                  CollapsibleBlock,
                  { measureKey: 'overall-check' },
                  h(
                    'div',
                    { className: 'pp-meta', style: { marginTop: 4 } },
                    '怎么核对：' + overallCheck.check,
                  ),
                  ...claimNodes(overallCheck.claims, { marginTop: 2 }),
                ),
                overallCheck.missing
                  ? h(
                      'div',
                      { className: 'pp-problem' },
                      '整体核对还缺声明：先在 project.md 的「## 核对」里补写，再重新批准计划；补全之前不能验收、不能收尾。',
                    )
                  : null,
                overallPending
                  ? h(
                      'div',
                      { className: 'pp-problem' },
                      '整体核对刚改过，当前计划批准已失效：用上面的计划批准卡重新点头（或敲 /manager approve）就行；已有逐条检查的批准与「需重验」不会被重置。',
                    )
                  : null,
              )
            : null,
        ),
        retiredCriteria.length > 0
          ? h('p', { className: 'pp-quiet', style: { marginTop: 8 } },
              '不再使用的旧编号（不会被重新用上）：' + retiredCriteria.join('、'))
          : null,
      )
    }

    function renderParts(parts) {
      if (parts.length === 0) return h('p', { className: 'pp-quiet' }, '还没有计划。')
      return h(
        'div',
        null,
        h('h2', { className: 'pp-section' }, '分成哪几块活'),
        h(CollapsibleNote, { className: 'pp-meta', style: { marginBottom: 8 } }, '每一块活交给一个子对话去做。'),
        h(
          'div',
          { className: 'pp-scroll-box' },
          parts.map(function (part) {
          const dependsOn = part.dependsOn.length > 0 ? part.dependsOn.join('、') : '无'
          return h(
            'div',
            { key: part.id, className: 'pp-card' },
            h(
              'div',
              { className: 'pp-line' },
              h('span', { className: 'pp-name' }, part.id),
              h('span', { className: 'pp-meta' }, part.title),
              h('span', { className: 'pp-meta' }, part.statusLabel),
              h('span', { className: 'pp-meta' }, '重试 ' + part.attempts + ' 次'),
            ),
            h(
              CollapsibleBlock,
              { measureKey: part.id },
              h(
                'div',
                { className: 'pp-meta', style: { marginTop: 4 } },
                '要交的证据：' + part.evidence + ' · 先做：' + dependsOn + ' · 会动这些文件：' + (part.files.join('、') || '无'),
              ),
              part.latestCheck
                ? h(
                    'div',
                    { className: 'pp-review-box' },
                    h(
                      'div',
                      { className: 'pp-meta' },
                      '最近一次检查（第 ' +
                        part.latestCheck.attempt +
                        ' 次 · ' +
                        part.latestCheck.statusLabel +
                        '）',
                    ),
                    checkViewNodes(part.latestCheck.checks),
                  )
                : null,
              reviewLines(part.review),
            ),
            part.strayUnchecked
              ? h('div', { className: 'pp-warn' }, '没法查有没有动计划外的文件（不是 git 仓库，或 git 跑不起来）')
              : part.stray.length > 0
                ? h(
                    'div',
                    { className: 'pp-warn' },
                    '动了计划外的文件：' + part.stray.join('、') + (part.strayUnreliable ? '（同时有几块活在跑时归属不可靠，仅供参考）' : ''),
                  )
                : null,
            part.stale
              ? h(
                  'div',
                  { className: 'pp-warn' },
                  '这块活的旧待确认结果已经作废：它覆盖的检查或声明后来改过并重新批准了，不能再点头；重新派分并验收后才能算完成。',
                )
              : null,
          )
          }),
        ),
      )
    }

    function renderApprovals(approvals) {
      // 空也要留着：区块整个消失，会让人以为「没有审批」和「面板没读」是一回事。
      const body =
        approvals.length === 0
          ? h('p', { className: 'pp-quiet' }, '还没有批准或打回的记录。')
          : h(
              'div',
              { style: { marginTop: 8 } },
              approvals.map(function (record, index) {
                return h(
                  'div',
                  { key: index, className: 'pp-meta', style: { marginBottom: 4 } },
                  formatTime(record.at) + ' · ' + record.kindLabel + (record.note ? '：' + record.note : ''),
                )
              }),
            )

      return h(
        'details',
        { style: { marginTop: 20 } },
        h('summary', { className: 'pp-section', style: { margin: 0 } }, '谁批准过、打回过（' + approvals.length + '）'),
        body,
      )
    }

    function renderAcceptance(stage) {
      const lines = {
        none: '还没到最后这一步：所有活都验过之后才轮到它。',
        'needs-run': '所有活都验过了，但项目还没算交付 —— 现在把「怎样算做完」整体真的跑一遍（让模型用 manager_accept 记下结果）。',
        'pending-confirmation': '整体跑完了，结果在等你点头。',
        returned: '上一轮被打回了' + (stage.reason ? '：' + stage.reason : '。'),
        done: '已确认 —— 项目完成。',
      }
      const hasBody = Boolean(
        stage.summary ||
          (stage.evidence && stage.evidence.length > 0) ||
          (stage.checks && stage.checks.length > 0) ||
          stage.overall,
      )
      return h(
        'div',
        { style: { marginTop: 20 } },
        h('h2', { className: 'pp-section' }, '最后整体再验一遍'),
        h(
          'div',
          { className: 'pp-card' },
          h('p', { className: 'pp-text' }, lines[stage.state] || lines.none),
          stage.stale === true
            ? h(
                'div',
                { className: 'pp-warn' },
                '上一轮收尾验收的旧结果已经作废：之后有检查或声明改过并重新批准了，旧结果不能再确认，要重新跑一遍再点头。',
              )
            : null,
          hasBody
            ? h(
                CollapsibleBlock,
                { key: stage.state || 'acceptance', measureKey: 'acceptance' },
                stage.summary ? h('p', { className: 'pp-text' }, '摘要：' + stage.summary) : null,
                evidenceLines(stage.evidence),
                stage.checks && stage.checks.length > 0
                  ? h(
                      'div',
                      { className: 'pp-review-box' },
                      h(
                        'div',
                        { className: 'pp-meta' },
                        stage.stale === true
                          ? '已作废的上一轮收尾验收重跑的检查与当时声明（仅作历史）'
                          : '最近一次收尾验收重跑的检查与当时声明',
                      ),
                      checkViewNodes(stage.checks),
                    )
                  : null,
                stage.overall
                  ? h(
                      'div',
                      { className: 'pp-review-box' },
                      h(
                        'div',
                        { className: 'pp-meta' },
                        '整体核对（项目级命令检查，不占 AC 编号）' +
                          (stage.stale === true ? '（旧结果，已作废，仅作历史）' : ''),
                      ),
                      checkViewNodes([stage.overall]),
                    )
                  : null,
              )
            : null,
        ),
      )
    }

    function renderProblems(problems) {
      const keys = Object.keys(problems || {})
      if (keys.length === 0) return null
      return h(
        'div',
        { style: { marginBottom: 12 } },
        keys.map(function (key) {
          return h('p', { key: key, className: 'pp-problem' }, plainProblem(problems[key]))
        }),
      )
    }

    // ── 纯判定：进的是宿主给的数据，出的是能直接断言的东西 ────────────
    // 这几条不碰 React、不碰网络，测试直接喂数据（见 test/client.test.js）。

    /** 一份裁决的身份：换了裁决，上一张卡的结果就不该再显示。 */
    function decisionKey(decision) {
      if (!decision) return ''
      const candidates = (decision.candidates || [])
        .map(function (item) {
          return item.partId
        })
        .join(',')
      return [decision.kind || '', decision.partId || '', candidates, decision.problem || ''].join('|')
    }

    /** 这份详情是不是属于当前选中的项目：切项目时，上一个项目的卡绝不能当成本项目的来画。 */
    function detailBelongsTo(payload, selected) {
      if (!payload || payload.ok !== true || !payload.project) return false
      return selected !== null && selected !== undefined && payload.project.slug === selected
    }

    /** 四种裁决的文案。判定不在浏览器里：宿主算好 decision，这里只翻成话。 */
    const GATE_COPY = {
      'approve-plan': { title: '这份计划等你点头', yesLabel: '同意，开始执行', noLabel: '打回' },
      unblock: { title: '有活卡住了', yesLabel: '已处理，继续', noLabel: null },
      'confirm-part': { title: '这块活等你确认', yesLabel: '确认完成', noLabel: '打回' },
      'confirm-acceptance': {
        title: '最后整体再验一遍，等你点头',
        yesLabel: '确认，项目完成',
        noLabel: '打回',
      },
    }

    function gateText(decision) {
      if (decision.kind === 'approve-plan') {
        let text =
          '这份计划把活分成 ' + decision.partsCount + ' 块，一共要满足 ' + decision.criteriaCount +
          ' 条「怎样算做完」。'
        if (decision.overallCheck) {
          text += ' 项目级整体核对也随计划一起批准（不占 AC 编号），它的命令与声明列在下面。'
        }
        if (decision.verifyPending === true) {
          text += ' 整体核对刚改过，所以这次要重新批准计划；已有逐条检查的批准与「需重验」状态不会被重置。'
        }
        if ((decision.missingClaims || []).length > 0) {
          text +=
            ' 其中这些标准还是旧检查、缺检查声明：' + decision.missingClaims.join('、') +
            '。先在 acceptance.md 补写声明（不改标准正文）；' +
            (decision.verifyPending === true
              ? '补写后用 /manager approve 重新批准计划（只重钉整体核对），随后 AC 检查若仍待批准，再用 /manager approve-criteria 逐条批准。'
              : '补写后用 /manager approve 批准计划，计划会一次收下每条检查及其声明。')
        }
        return (
          text +
          '每条检查及其声明列在下面，同意计划 = 同意每条检查及其声明。点头之后就开始把活交给子对话去做；打回要写理由。'
        )
      }
      if (decision.kind === 'unblock') {
        const many = (decision.candidates || []).length > 1
        return many
          ? '这些活卡住了，一直交不出去。处理完一个点一个「已处理」，写一句怎么处理的就行。'
          : '这块活卡住了，一直交不出去。处理完点「已处理」，写一句怎么处理的就行。'
      }
      if (decision.kind === 'confirm-part') {
        const missing = decision.missingClaims || []
        const warning = missing.length > 0
          ? ' 有旧检查还缺声明（' + missing.join('、') +
            '）：先补写声明并用 /manager approve-criteria 批准；补齐前不能按旧材料确认，批准之后要重新派分验收。'
          : ''
        // 多块活同时等确认：一块一张卡，各自点头或写理由打回，不替用户挑一个。
        if ((decision.candidates || []).length > 1) {
          return '这几块活都做完了，材料摊在下面：一块一块看，每块可以「确认完成」，或者写理由「打回」。' + warning
        }
        return (decision.summary || '这块活做完了，材料摊在上面，等你亲眼看一眼。') + warning
      }
      if (decision.kind === 'confirm-acceptance') {
        const missing = decision.missingClaims || []
        return (
          (decision.summary || '最后整体那一遍跑完了，等你点头。') +
          (missing.length > 0
            ? ' 这些标准还是缺声明的旧检查（' + missing.join('、') +
              '）：先补写声明并用 /manager approve-criteria 逐条批准，再重新跑一遍收尾验收；补齐前不能按旧结果确认。'
            : '')
        )
      }
      return decision.summary || '最后整体那一遍跑完了，等你点头。'
    }

    /**
     * 多块活同时等确认时，每个候选一张卡：卡上的「确认完成」「打回」都带着自己的 partId。
     * 动作名仍取自宿主给的裁决（`decision.actions`），浏览器只补「处理哪一个」。
     */
    function confirmCards(decision) {
      const actions = decision.actions || {}
      return (decision.candidates || []).map(function (item) {
        return {
          key: item.partId,
          partId: item.partId,
          title: '这块活等你确认：' + item.partId + '「' + item.title + '」',
          summary: item.summary || '',
          evidence: item.evidence || [],
          checks: item.checks || [],
          missingClaims: item.missingClaims || [],
          yes: Object.assign({}, actions.yes, { partId: item.partId }),
          no: Object.assign({}, actions.no, { partId: item.partId }),
        }
      })
    }

    /** 当前该出现的裁决：宿主算好，这里只翻成一张卡。 */
    function gateSpec(detail) {
      const decision = detail.decision
      if (!decision) return null
      const key = decisionKey(decision)

      // 宿主给不出一个能点的动作（例如别的读盘问题）：照实说，不给按钮让人点错。
      if (decision.kind === null) {
        return decision.problem
          ? { key: key, title: '等你处理', text: decision.problem, evidence: [], only: true }
          : null
      }

      const copy = GATE_COPY[decision.kind]
      // 宿主认得、这一版插件不认得（插件比宿主旧）：照实说一句，别让整张卡静默消失。
      if (!copy) {
        return {
          key: key,
          title: '等你处理',
          text:
            '插件说有一件事等你拿主意，但这一版面板不认识「' + decision.kind +
            '」：升级插件后再看，或者直接问模型。',
          evidence: [],
          only: true,
        }
      }

      const candidates = decision.candidates || null
      const many = candidates !== null && candidates.length > 1
      const title =
        decision.kind === 'confirm-part'
          ? many
            ? '这几块活等你确认：一共 ' + candidates.length + ' 块'
            : '这块活等你确认：' + decision.partId + '「' + decision.title + '」'
          : copy.title

      return {
        key: key,
        kind: decision.kind,
        title: title,
        text: gateText(decision),
        // 同时还有别的事在等：说一句，别让人以为点完这张就没事了。
        alsoWaiting: typeof decision.alsoWaiting === 'number' ? decision.alsoWaiting : 0,
        evidence: decision.evidence || [],
        // 待确认部分 / 收尾确认卡当时凭的检查结果与声明快照（宿主已翻成视图）。
        checks: decision.checks || [],
        overall: decision.overall || null,
        candidates: candidates,
        // 计划批准卡要摊开的材料：每条检查连同声明原文（宿主已在裁决里算好）。
        criteria: decision.criteria || [],
        // 整体核对随计划一起批准：命令与两项声明也摊在卡上，重批时同样可见。
        overallCheck: decision.overallCheck || null,
        verifyPending: decision.verifyPending === true,
        // 旧检查缺声明：计划批准 / 待确认卡据此照实说「现在为什么还不能点头」。
        missingClaims: decision.missingClaims || [],
        // 多块活同时等确认：一块一张卡，各自带着自己的 partId 提交。
        cards: decision.kind === 'confirm-part' && many ? confirmCards(decision) : null,
        yesLabel: copy.yesLabel,
        noLabel: copy.noLabel,
        yes: decision.actions.yes,
        no: decision.actions.no,
        yesRequiresReason: decision.actions.yes && decision.actions.yes.requiresReason === true,
      }
    }

    /** 裁决卡片的按钮：多个候选时逐个点，否则一是一否。 */
    function renderGateActions(spec, gate, many) {
      // 已经成功、还在等刷新：先别让同一件事被点第二次。
      const done = gate.result !== null && gate.result.key === spec.key && gate.result.ok === true

      if (many) {
        return h(
          'div',
          { className: 'pp-candidates' },
          spec.candidates.map(function (item) {
            return h(
              'div',
              { key: item.partId, className: 'pp-line' },
              h('span', { className: 'pp-name' }, item.partId),
              h('span', { className: 'pp-meta' }, item.title),
              h('span', { className: 'pp-meta' }, item.status === 'interrupted' ? '断在半路' : '阻塞'),
              h(
                'button',
                {
                  type: 'button',
                  className: 'pp-btn pp-btn-primary',
                  // 动作名由宿主的裁决给（spec.yes），这里只补上「处理哪一个」；
                  // 理由空着也让点 —— 空理由该怎么拒是宿主说了算，它的话要显示出来。
                  disabled: gate.busy || done,
                  onClick: function () {
                    gate.submit(Object.assign({}, spec.yes, { partId: item.partId }), spec.key)
                  },
                },
                '已处理',
              ),
            )
          }),
        )
      }

      return h(
        'div',
        { className: 'pp-actions' },
        h(
          'button',
          {
            type: 'button',
            className: 'pp-btn pp-btn-primary',
            disabled: gate.busy || done || (spec.yesRequiresReason && gate.reason.trim() === ''),
            onClick: function () {
              gate.submit(spec.yes, spec.key)
            },
          },
          gate.busy ? '提交中…' : done ? '已提交' : spec.yesLabel,
        ),
        // 解除阻塞没有「打回」这个动作，所以这里可能只有一个按钮。
        spec.no
          ? h(
              'button',
              {
                type: 'button',
                className: 'pp-btn',
                disabled: gate.busy || done,
                onClick: function () {
                  gate.setMode('reject')
                },
              },
              spec.noLabel,
            )
          : null,
      )
    }

    function renderGate(detail, gate) {
      const spec = gateSpec(detail)
      if (spec === null) return null

      const rejecting = gate.mode === 'reject'
      const many = spec.candidates !== null && spec.candidates.length > 1
      // 多个候选时也要理由：每个「已处理」都得说一句怎么处理的。
      const needsReason = rejecting || spec.yesRequiresReason === true || many
      // 成功/失败的回执只属于提交时那一份裁决：换了裁决就别把旧话挂在新的卡上。
      const result = gate.result !== null && gate.result.key === spec.key ? gate.result : null
      const done = result !== null && result.ok === true
      const resultNode = result
        ? h(
            'p',
            { className: result.ok ? 'pp-result' : 'pp-result pp-problem' },
            result.ok ? result.text : plainProblem(result.problem),
          )
        : null

      // 状态自相矛盾时只把话说清楚，不给按钮。
      if (spec.only === true) {
        return h(
          'div',
          { className: 'pp-card pp-gate' },
          h('h2', { className: 'pp-section', style: { marginTop: 0 } }, spec.title),
          h(CollapsibleNote, { key: spec.key, className: 'pp-text' }, spec.text),
        )
      }

      // 多块活同时等确认：一块一张卡，各自「确认完成」「打回」并带着自己的 partId 提交。
      // 打回理由共用一个输入框：用户一次处理一块，提交完这块就从下一份裁决里消失。
      if (spec.cards !== null && spec.cards.length > 0) {
        return h(
          'div',
          null,
          h(
            'div',
            { className: 'pp-card pp-gate' },
            h('h2', { className: 'pp-section', style: { marginTop: 0 } }, spec.title),
            h(CollapsibleNote, { key: spec.key, className: 'pp-text' }, spec.text),
            h('textarea', {
              className: 'pp-reason',
              placeholder: '打回理由（点「打回」时必填）：哪里不对、要怎么改',
              value: gate.reason,
              onChange: function (event) {
                gate.setReason(event.target.value)
              },
            }),
            resultNode,
          ),
          spec.cards.map(function (card) {
            return h(
              'div',
              { key: card.key, className: 'pp-card pp-gate' },
              h('h2', { className: 'pp-section', style: { marginTop: 0 } }, card.title),
              h('p', { className: 'pp-text' }, '摘要：' + (card.summary || '（没写摘要）')),
              evidenceLines(card.evidence),
              (card.missingClaims || []).length > 0
                ? h('p', { className: 'pp-problem' },
                    '这块活覆盖的 ' + card.missingClaims.join('、') +
                    ' 还是旧检查、缺检查声明：先补写声明并用 approve-criteria 批准，再重新派分验收；现在不能按旧材料确认。')
                : null,
              checkViewNodes(card.checks),
              h(
                'div',
                { className: 'pp-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'pp-btn pp-btn-primary',
                    disabled: gate.busy || done,
                    onClick: function () {
                      gate.submit(card.yes, spec.key)
                    },
                  },
                  gate.busy ? '提交中…' : '确认完成',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'pp-btn pp-btn-danger',
                    // 理由空着也让点：拦不拦、怎么拒由宿主的规则说，它那句原文才显示得出来。
                    disabled: gate.busy || done,
                    onClick: function () {
                      gate.submit(card.no, spec.key)
                    },
                  },
                  '打回',
                ),
              ),
            )
          }),
        )
      }

      return h(
        'div',
        { className: 'pp-card pp-gate' },
        h('h2', { className: 'pp-section', style: { marginTop: 0 } }, spec.title),
        h(CollapsibleNote, { key: spec.key, className: 'pp-text' }, spec.text),
        spec.alsoWaiting > 0
          ? h('p', { className: 'pp-quiet' }, '另有 ' + spec.alsoWaiting + ' 件在等你')
          : null,
        (spec.kind === 'confirm-part' || spec.kind === 'confirm-acceptance') &&
        (spec.missingClaims || []).length > 0
          ? h('p', { className: 'pp-problem' },
              spec.kind === 'confirm-part'
                ? '这次确认依据的检查里，' + spec.missingClaims.join('、') +
                  ' 还是旧检查、缺检查声明：先补写声明并用 approve-criteria 批准，再重新派分验收；现在不能按旧材料确认。'
                : '这次收尾确认依据的检查里，' + spec.missingClaims.join('、') +
                  ' 还是旧检查、缺检查声明：先补写声明并用 approve-criteria 批准，再重新跑一遍收尾验收；现在不能按旧结果确认。')
          : null,
        spec.kind === 'approve-plan' && (spec.criteria.length > 0 || spec.overallCheck)
          ? h(
              'div',
              { className: 'pp-plan-material' },
              spec.overallCheck
                ? h(
                    'div',
                    { key: 'overall-check', className: 'pp-material-card' },
                    h(
                      'div',
                      { className: 'pp-meta' },
                      '整体核对（项目级命令检查，不占 AC 编号）　｜　怎么核对：' + spec.overallCheck.check,
                    ),
                    claimNodes(spec.overallCheck.claims, { marginLeft: 12 }),
                  )
                : null,
              spec.criteria.map(function (item) {
                return h(
                  'div',
                  { key: item.id, className: 'pp-material-card' },
                  h(
                    'div',
                    { className: 'pp-meta' },
                    item.id + '　' + item.text + '　｜　怎么核对：' + item.check,
                  ),
                  claimNodes(item.claims, { marginLeft: 12 }),
                )
              }),
            )
          : null,
        evidenceLines(spec.evidence),
        checkViewNodes(spec.checks),
        checkViewNodes(spec.overall ? [spec.overall] : []),
        needsReason
          ? h(
              'div',
              null,
              h('textarea', {
                className: 'pp-reason',
                placeholder: rejecting
                  ? '打回理由（必填）：哪里不对、要怎么改'
                  : '怎么处理的（必填）：少了什么、补了什么',
                value: gate.reason,
                onChange: function (event) {
                  gate.setReason(event.target.value)
                },
              }),
              // 多个部分同时卡住：一行一个「已处理」，各自指名 —— 不能替用户挑一个。
              many
                ? renderGateActions(spec, gate, true)
                : h(
                    'div',
                    { className: 'pp-actions' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: rejecting ? 'pp-btn pp-btn-danger' : 'pp-btn pp-btn-primary',
                        // 理由空着也让点：拦不拦、怎么拒由宿主说，宿主那句原文才显示得出来。
                        disabled: gate.busy || done,
                        onClick: function () {
                          gate.submit(rejecting ? spec.no : spec.yes, spec.key)
                        },
                      },
                      gate.busy ? '提交中…' : rejecting ? '提交打回' : done ? '已提交' : spec.yesLabel,
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'pp-btn',
                        disabled: gate.busy,
                        onClick: function () {
                          gate.setMode('idle')
                        },
                      },
                      '取消',
                    ),
                  ),
            )
          : renderGateActions(spec, gate, many),
        resultNode,
      )
    }

    function renderDetail(detail, gate, extras) {
      const more = extras || {}
      return h(
        'div',
        { className: 'pp-detail' },
        renderProblems(detail.problems),
        h(
          'div',
          { className: 'pp-card' },
          h(
            'div',
            { className: 'pp-line' },
            h('span', { className: 'pp-name', style: { fontSize: 16 } }, detail.project.name),
            h('span', { className: 'pp-meta' }, detail.project.phaseLabel),
            h('span', { className: 'pp-meta' }, '最后更新 ' + formatTime(detail.updatedAt)),
          ),
          detail.project.goal
            ? h(CollapsibleNote, { key: detail.project.slug || 'goal', className: 'pp-text' }, detail.project.goal)
            : null,
        ),
        renderGate(detail, gate),
        renderCriteria(
          detail.criteria,
          detail.retiredCriteria,
          detail.overallCheck,
          detail.project && detail.project.verifyPending === true,
        ),
        renderParts(detail.parts),
        renderApprovals(detail.approvals),
        renderAcceptance(detail.acceptanceStage),
        h(DetailExtras, {
          detail: detail,
          submit: more.submit,
          busy: more.busy,
          result: more.result,
        }),
      )
    }

    /** 自绘工作区下拉：原生 <select> 的弹出层是浏览器/系统画的，CSS 改不了。 */
    function WorkspacePicker(props) {
      const [open, setOpen] = React.useState(false)
      const boxRef = React.useRef(null)

      React.useEffect(
        function () {
          if (!open) return undefined
          function onPointer(event) {
            if (boxRef.current && !boxRef.current.contains(event.target)) setOpen(false)
          }
          function onKey(event) {
            if (event.key !== 'Escape') return
            // 抽屉也用 Esc 收起。菜单在最上层，用 capture 阶段抢在抽屉之前拦下这一次：
            // 一层一层退，别一下把菜单和抽屉一起关掉。
            event.stopPropagation()
            event.stopImmediatePropagation()
            setOpen(false)
          }
          document.addEventListener('mousedown', onPointer)
          document.addEventListener('keydown', onKey, true)
          return function () {
            document.removeEventListener('mousedown', onPointer)
            document.removeEventListener('keydown', onKey, true)
          }
        },
        [open],
      )

      const current = props.workspaces.find(function (item) {
        return item.path === props.chosen
      })

      return h(
        'div',
        { className: 'pp-picker', ref: boxRef },
        h(
          'button',
          {
            type: 'button',
            className: 'pp-select',
            'aria-haspopup': 'listbox',
            'aria-expanded': open,
            onClick: function () {
              setOpen(function (value) {
                return !value
              })
            },
          },
          h('span', { className: 'pp-select-label' }, current ? current.title || current.path : '选择工作区'),
          // 当前工作区有东西在等：下拉按钮上先给一个点。
          props.waitingByPath && props.waitingByPath[props.chosen]
            ? h('span', { className: 'pp-ws-dot', title: '这个工作区有项目在等用户' })
            : null,
          h('span', { className: 'pp-caret', 'aria-hidden': true }),
        ),
        open
          ? h(
              'div',
              { className: 'pp-menu', role: 'listbox' },
              props.workspaces.map(function (item) {
                const active = item.path === props.chosen
                return h(
                  'button',
                  {
                    key: item.path,
                    type: 'button',
                    role: 'option',
                    'aria-selected': active,
                    className: active ? 'pp-menu-item is-active' : 'pp-menu-item',
                    title: item.path,
                    onClick: function () {
                      props.onPick(item.path)
                      setOpen(false)
                    },
                  },
                  h(
                    'span',
                    { className: 'pp-menu-text' },
                    h('span', { className: 'pp-menu-title' }, item.title || item.path),
                    h('span', { className: 'pp-menu-path' }, item.path),
                  ),
                  // 每个工作区各有一个点，靠右：不必挨个点开才知道是哪个在等。
                  props.waitingByPath && props.waitingByPath[item.path]
                    ? h('span', { className: 'pp-ws-dot', title: '这个工作区有项目在等用户' })
                    : null,
                )
              }),
            )
          : null,
      )
    }

    /**
     * 抽屉里的控制区：工作区 / 自检 / 刷新。标题与说明由抽屉的标题行画，
     * 这里只放控件，不重复画一遍标题、也不加分隔线。
     */
    function PanelHead(props) {
      return h(
        'div',
        { className: 'pp-head' },
        h(
          'div',
          { className: 'pp-controls' },
          props.workspaces.length === 0
            ? null
            : h(
                'label',
                { className: 'pp-label' },
                '工作区',
                h(WorkspacePicker, {
                  workspaces: props.workspaces,
                  chosen: props.chosen,
                  waitingByPath: props.waitingByPath,
                  onPick: props.onPick,
                }),
              ),
          h(
            'button',
            {
              type: 'button',
              className: 'pp-btn',
              'aria-expanded': props.doctorOpen,
              onClick: props.onToggleDoctor,
            },
            '自检',
          ),
          h('button', { type: 'button', className: 'pp-btn', onClick: props.onRefresh }, '刷新'),
        ),
      )
    }

    function Panel(props) {
      // 工作区列表来自宿主：面板不猜路径，也不读文件系统。
      const workspaces = props.useWorkspaces(function (snapshot) {
        return snapshot.items
      })

      const [chosen, setChosen] = React.useState(null)
      const [tick, setTick] = React.useState(0)
      const [projects, setProjects] = React.useState({ status: 'idle' })
      const [selected, setSelected] = React.useState(null)
      const [detail, setDetail] = React.useState({ status: 'idle' })
      // 哪些工作区有项目在等用户：给工作区下拉画点，也是侧栏提示点的来源。
      const waiting = useWaiting()

      // 记住工作区列表：侧栏图标不一定拿得到它，靠这份记住的继续扫描。
      const workspaceKey = scanPlan(workspaces).join('\n')
      React.useEffect(
        function () {
          rememberWorkspaces(workspaces)
        },
        [workspaceKey],
      )

      const [gateMode, setGateMode] = React.useState('idle')
      const [gateReason, setGateReason] = React.useState('')
      const [gateBusy, setGateBusy] = React.useState(false)
      const [gateResult, setGateResult] = React.useState(null)
      // 顶部「自检」抽屉：只读，打开时才去读一次宿主装配好的 doctor 报告。
      const [doctorOpen, setDoctorOpen] = React.useState(false)
      const [doctor, setDoctor] = React.useState({ status: 'idle' })
      const [doctorTick, setDoctorTick] = React.useState(0)

      // 「这次提交是替哪个项目发的」：回来的结果只认当时那个项目。
      const selectionKey = chosen === null || selected === null ? '' : chosen + '\u0000' + selected
      const selectionRef = React.useRef(selectionKey)
      const submitToken = React.useRef(0)
      React.useEffect(
        function () {
          selectionRef.current = selectionKey
        },
        [selectionKey],
      )

      const refreshNow = React.useCallback(function () {
        setTick(function (value) {
          return value + 1
        })
      }, [])

      // 默认选当前会话所在的工作区；认不出（或它不在列表里）就退回「最近有活动」。
      // 用户自己选过之后就不再改它。
      React.useEffect(
        function () {
          if (chosen !== null || workspaces.length === 0) return
          const preferred = defaultWorkspacePath(workspaces, props.defaultWorkspace)
          setChosen(preferred !== null ? preferred : newestFirst(workspaces)[0].path)
        },
        [chosen, workspaces, props.defaultWorkspace],
      )

      // 轮询 + 窗口聚焦即刷 + 手动刷新，都走同一个 tick。
      React.useEffect(function () {
        const id = setInterval(refreshNow, POLL_MS)
        return function () {
          clearInterval(id)
        }
      }, [refreshNow])

      React.useEffect(function () {
        function onFocus() {
          refreshNow()
        }
        window.addEventListener('focus', onFocus)
        return function () {
          window.removeEventListener('focus', onFocus)
        }
      }, [refreshNow])

      React.useEffect(
        function () {
          if (chosen === null) return undefined
          let alive = true
          requestJson(API + '/projects?workspace=' + encodeURIComponent(chosen), {
            headers: { accept: 'application/json' },
          })
            .then(function (payload) {
              if (!alive) return
              setProjects({ status: 'ready', payload: payload })
              setSelected(function (current) {
                const items = (payload && payload.projects) || []
                if (current !== null && items.some(function (item) { return item.slug === current })) return current
                return items.length > 0 ? items[0].slug : null
              })
            })
            .catch(function (error) {
              if (!alive) return
              setProjects(function (current) {
                // 刷新失败不清空上一次读到的内容，只标成可能过期。
                if (current.status === 'ready' && current.payload) {
                  return { status: 'ready', payload: current.payload, stale: true, problem: messageOf(error) }
                }
                return { status: 'error', problem: messageOf(error) }
              })
            })
          return function () {
            alive = false
          }
        },
        [chosen, tick],
      )

      React.useEffect(
        function () {
          if (chosen === null || selected === null) {
            // 每 2 秒都造一个新对象会让整页白白重渲染一次：只在真需要时换。
            setDetail(function (current) {
              return current.status === 'idle' ? current : { status: 'idle' }
            })
            return undefined
          }
          let alive = true
          requestJson(
            API + '/project?workspace=' + encodeURIComponent(chosen) + '&name=' + encodeURIComponent(selected),
            { headers: { accept: 'application/json' } },
          )
            .then(function (payload) {
              if (alive) setDetail({ status: 'ready', payload: payload })
            })
            .catch(function (error) {
              if (!alive) return
              setDetail(function (current) {
                if (current.status === 'ready' && current.payload) {
                  return { status: 'ready', payload: current.payload, stale: true, problem: messageOf(error) }
                }
                return { status: 'error', problem: messageOf(error) }
              })
            })
          return function () {
            alive = false
          }
        },
        [chosen, selected, tick],
      )

      // 自检：抽屉打开时读一次；换工作区或点「重新自检」时重读。
      React.useEffect(
        function () {
          if (!doctorOpen) return undefined
          if (chosen === null) {
            setDoctor({ status: 'error', problem: '还没有选工作区' })
            return undefined
          }
          let alive = true
          setDoctor({ status: 'loading' })
          requestJson(API + '/doctor?workspace=' + encodeURIComponent(chosen), {
            headers: { accept: 'application/json' },
          })
            .then(function (payload) {
              if (alive) setDoctor({ status: 'ready', payload: payload })
            })
            .catch(function (error) {
              if (alive) setDoctor({ status: 'error', problem: messageOf(error) })
            })
          return function () {
            alive = false
          }
        },
        [doctorOpen, chosen, doctorTick],
      )

      // 面板读到的最新结论不再直接写进提示点：一个项目的结论不等于整个工作区的
      // 结论（同一工作区里还有别的项目在等）。提示点只信宿主 /awaiting 的汇总。

      // 换项目时清掉上一个项目的裁决草稿与结果，并让还在路上的提交作废。
      React.useEffect(
        function () {
          submitToken.current += 1
          setGateMode('idle')
          setGateReason('')
          setGateResult(null)
          setGateBusy(false)
        },
        [chosen, selected],
      )

      const submit = React.useCallback(
        function (action, key, extra) {
          if (chosen === null || selected === null) return
          const target = selectionKey
          const token = ++submitToken.current
          // 只有「还是同一个项目、还是这一次提交」时，回来的结果才算数。
          const mine = function () {
            return token === submitToken.current && selectionRef.current === target
          }
          setGateBusy(true)
          setGateResult(null)
          // 裁决卡用 gateReason；「更多操作」用它自己表单里的理由。
          const reason =
            extra && typeof extra.reason === 'string' ? extra.reason : gateReason.trim()

          const controller = typeof AbortController === 'function' ? new AbortController() : null
          const timer = controller
            ? setTimeout(function () {
                controller.abort()
              }, SUBMIT_TIMEOUT_MS)
            : null

          requestJson(API + '/gate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            signal: controller ? controller.signal : undefined,
            body: JSON.stringify({
              workspace: chosen,
              name: selected,
              // 动作名由宿主的裁决给出，浏览器不自己挑方法。
              gate: action && action.action,
              part: action && action.partId,
              reason: reason,
              // 单独批准检查要指名哪几条：勾选结果原样交给宿主。
              ids: extra && Array.isArray(extra.ids) ? extra.ids : undefined,
            }),
          })
            .then(function (payload) {
              if (timer !== null) clearTimeout(timer)
              if (!mine()) return
              setGateBusy(false)
              if (payload && payload.ok === true) {
                setGateMode('idle')
                setGateReason('')
                setGateResult({ ok: true, key: key, text: payload.text || '已提交' })
                refreshNow()
                // 裁决刚变，提示点别等下一个 5 秒。
                refreshWaiting()
              } else {
                setGateResult({
                  ok: false,
                  key: key,
                  problem: (payload && payload.problem) || '提交失败',
                })
              }
            })
            .catch(function (error) {
              if (timer !== null) clearTimeout(timer)
              if (!mine()) return
              setGateBusy(false)
              const timedOut = error && error.name === 'AbortError'
              setGateResult({
                ok: false,
                key: key,
                problem: timedOut
                  ? '提交超时（' + Math.round(SUBMIT_TIMEOUT_MS / 1000) + ' 秒）：宿主没回应，刷新看看它记下没有'
                  : messageOf(error),
              })
            })
        },
        [chosen, selected, gateReason, refreshNow, selectionKey],
      )

      const current = workspaces.find(function (item) {
        return item.path === chosen
      })

      const gate = {
        mode: gateMode,
        reason: gateReason,
        busy: gateBusy,
        result: gateResult,
        setMode: setGateMode,
        setReason: setGateReason,
        submit: submit,
      }

      // 「更多操作」与裁决卡共用同一条写通道，只是回执按动作名分开。
      const extras = { submit: submit, busy: gateBusy, result: gateResult }

      return h(
        'div',
        { className: 'pp-embed' },
        h(PanelHead, {
          workspaces: workspaces,
          chosen: chosen,
          waitingByPath: waiting.byPath,
          onPick: function (path) {
            setChosen(path)
            setSelected(null)
          },
          doctorOpen: doctorOpen,
          onToggleDoctor: function () {
            setDoctorOpen(function (value) {
              return !value
            })
          },
          onRefresh: refreshNow,
        }),
        doctorOpen
          ? h(DoctorDrawer, {
              state: doctor,
              onRefresh: function () {
                setDoctorTick(function (value) {
                  return value + 1
                })
              },
              onClose: function () {
                setDoctorOpen(false)
              },
            })
          : null,
        // 内容区自己滚：上面那一条标题与按钮固定不动。
        h(
          'div',
          { className: 'pp-scroll' },
          renderBody({ workspaces, current, projects, selected, setSelected, detail, gate, extras, onRetry: refreshNow }),
        ),
      )
    }

    function renderBody(context) {
      if (context.workspaces.length === 0) {
        return h('p', { className: 'pp-quiet' }, '还没有工作区。先在 DSH 里打开一个目录。')
      }
      if (context.projects.status === 'idle' || context.projects.status === 'loading') {
        return h('p', { className: 'pp-quiet' }, '正在读取…')
      }
      if (context.projects.status === 'error') {
        return h(
          'div',
          null,
          h('p', { className: 'pp-problem' }, '读取失败：' + context.projects.problem),
          h('button', { type: 'button', className: 'pp-btn', onClick: context.onRetry }, '重试'),
        )
      }

      const payload = context.projects.payload
      if (!payload || payload.ok !== true) {
        return h('p', { className: 'pp-problem' }, payload && payload.problem ? payload.problem : '读取失败：返回结果读不懂')
      }

      const items = payload.projects || []
      if (items.length === 0) {
        return h(
          'div',
          null,
          h('p', { className: 'pp-meta' }, '工作区：' + (context.current ? context.current.path : '')),
          h('p', { className: 'pp-quiet' }, '这个工作区还没有项目。先在对话里启动一个。'),
        )
      }

      return h(
        'div',
        { className: 'pp-body' },
        h(
          'div',
          { className: 'pp-list' },
          context.projects.stale
            ? h('p', { className: 'pp-warn' }, '最近一次刷新失败，显示的是上一次读到的内容（可能已过期）：' + context.projects.problem)
            : null,
          items.map(function (item) {
            const active = item.slug === context.selected
            return h(
              'button',
              {
                key: item.slug,
                type: 'button',
                className: active ? 'pp-row is-active' : 'pp-row',
                onClick: function () {
                  context.setSelected(item.slug)
                },
              },
              h(
                'div',
                { className: 'pp-row-text' },
                h('div', { className: 'pp-row-name' }, item.ok ? item.name : item.slug),
                h(
                  'div',
                  { className: 'pp-row-meta' },
                  item.ok
                    ? (item.phaseLabel || item.phase) +
                      (item.updatedAt ? ' · 最后更新 ' + formatTime(item.updatedAt) : '')
                    : '读不出来',
                ),
                item.ok ? null : h('div', { className: 'pp-problem' }, item.problem),
              ),
              // 有东西在等的项目标出来，并写清是哪一种裁决 —— 不用点进去猜。
              item.ok && item.waiting
                ? h(
                    'span',
                    { className: 'pp-row-badge', title: '这个项目有东西在等你' },
                    h('span', { className: 'pp-row-dot', 'aria-hidden': true }),
                    waitingLabel(item.waitingKind),
                  )
                : null,
            )
          }),
        ),
        context.detail.status === 'idle' || context.detail.status === 'loading'
          ? h('div', { className: 'pp-detail' }, h('p', { className: 'pp-quiet' }, '正在读取详情…'))
          : context.detail.status === 'error'
            ? h(
                'div',
                { className: 'pp-detail' },
                h('p', { className: 'pp-problem' }, '读取失败：' + context.detail.problem),
                h('button', { type: 'button', className: 'pp-btn', onClick: context.onRetry }, '重试'),
              )
            : context.detail.payload.ok !== true
              ? h(
                  'div',
                  { className: 'pp-detail' },
                  h('p', { className: 'pp-problem' }, context.detail.payload.problem || '读取失败：返回结果读不懂'),
                  h('button', { type: 'button', className: 'pp-btn', onClick: context.onRetry }, '重试'),
                )
              // 手里还是上一个项目的详情：宁可不画，也不能让用户对着 A 的卡点掉 B 的动作。
              : !detailBelongsTo(context.detail.payload, context.selected)
                ? h('div', { className: 'pp-detail' }, h('p', { className: 'pp-quiet' }, '正在读取详情…'))
                : h(
                    'div',
                    { className: 'pp-detail' },
                    context.detail.stale
                      ? h('p', { className: 'pp-warn' }, '最近一次刷新失败，显示的是上一次读到的内容（可能已过期）')
                      : null,
                    renderDetail(context.detail.payload, context.gate, context.extras),
                  ),
      )
    }

    function PanelIcon(props) {
      // 全局扫描在插件加载时就起来了（见 apply），这里只订阅结果、画点。
      const waiting = useWaiting()
      const size = props && Number.isFinite(props.size) && props.size > 0 ? props.size : 16

      // 自检：图标挂没挂载、拿到的 any 是多少 —— 排查「点看不见」用。
      React.useEffect(
        function () {
          beacon('icon', { any: waiting.any ? '1' : '0', size: String(size) })
        },
        [waiting.any],
      )

      return h(
        'span',
        {
          style: {
            position: 'relative',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: size,
            height: size,
          },
        },
        h(
          'svg',
          { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true, style: { display: 'block' } },
          h('rect', { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.2 }),
          h('path', { d: 'M1.5 6h13', stroke: 'currentColor', strokeWidth: 1.2 }),
          h('path', { d: 'M5.5 6v7.5', stroke: 'currentColor', strokeWidth: 1.2 }),
          // 点画在 viewBox **里面**：不依赖 CSS 定位，侧栏也裁不掉。
          waiting.any
            ? h('circle', {
                cx: 12.5,
                cy: 12.5,
                r: 3,
                fill: 'var(--dsw-alias-state-warn-primary,#d97706)',
                stroke: 'var(--dsw-alias-bg-base,#fff)',
                strokeWidth: 1,
              })
            : null,
        ),
      )
    }

    /** 列表上标出「等的是哪一种裁决」：只画一个点看不出区别，得写出来。 */
    const WAITING_LABELS = {
      'approve-plan': '待批准计划',
      unblock: '待解除',
      'confirm-part': '待确认',
      'confirm-acceptance': '待收尾确认',
    }

    function waitingLabel(kind) {
      if (!kind) return ''
      return WAITING_LABELS[kind] ?? '待处理'
    }

    // 测试钩子：只有测试会先摆好这个全局；生产里它不存在，等于没有。
    if (globalThis.__PROJECT_PANEL_HOOKS__) {
      globalThis.__PROJECT_PANEL_HOOKS__.pure = {
        decisionKey: decisionKey,
        detailBelongsTo: detailBelongsTo,
        // 说明文字的折叠：视图是纯的，组件按真实布局量「有没有超过三行」。
        noteView: noteView,
        CollapsibleNote: CollapsibleNote,
        blockView: blockView,
        CollapsibleBlock: CollapsibleBlock,
        renderDetail: renderDetail,
        gateSpec: gateSpec,
        gateText: gateText,
        renderGate: renderGate,
        waitingLabel: waitingLabel,
        hasWaiting: hasWaiting,
        scanPlan: scanPlan,
        anyWaiting: anyWaiting,
        awaitingByPath: awaitingByPath,
        // 「更多操作」与「自检」抽屉：判定与文案的纯函数，外带两个可单独渲染的组件。
        moreActions: moreActions,
        pendingCriteriaIds: pendingCriteriaIds,
        moreResultOf: moreResultOf,
        moreConfirmView: moreConfirmView,
        plainProblem: plainProblem,
        doctorText: doctorText,
        DetailExtras: DetailExtras,
        DoctorDrawer: DoctorDrawer,
        // 顶部那一条与两块列表：测试直接调它们，断言「按钮在左上」「列表能自己滚」。
        PanelHead: PanelHead,
        renderCriteria: renderCriteria,
        renderParts: renderParts,
        renderAcceptance: renderAcceptance,
        pageCss: CSS,
        // 0.7.0：会话头入口按钮与右侧抽屉。组件与开合 store 都可单独渲染 / 断言。
        Panel: Panel,
        PanelButton: PanelButton,
        PanelDrawer: PanelDrawer,
        PanelIcon: PanelIcon,
        panelTitle: PANEL_TITLE,
        drawerOpen: drawerOpen,
        closeDrawer: closeDrawer,
        setDrawerOpen: setDrawerOpen,
        toggleDrawer: toggleDrawer,
        drawerKeyDown: drawerKeyDown,
        publishWaiting: publishWaiting,
        // 抽屉默认选哪个工作区：当前会话所在的那个，认不出退回「最近有活动」。
        mainSessionId: mainSessionId,
        sessionWorkspacePath: sessionWorkspacePath,
        defaultWorkspacePath: defaultWorkspacePath,
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        beacon('apply')
        // 提示点的全局扫描：挂在插件加载上，既不依赖某个组件先挂载，
        // 也不依赖图标能不能拿到工作区列表 —— 工作区清单由宿主的 /awaiting 给。
        ctx.effect(
          function () {
            const watch = startWaitingWatch(recallWorkspaces)
            // 面板提交完裁决后要能立刻催一次：句柄挂在 waitingStore 上，
            // 不再用模块级的可变函数指针。
            waitingStore.refresh = watch.refresh
            return function () {
              waitingStore.refresh = null
              watch.stop()
            }
          },
          'project_manager: waiting watch',
        )

        ctx.effect(
          function () {
            return ctx.locale.register(NS, { zh: { panel: PANEL_TITLE } })
          },
          'project_manager: panel dictionaries',
        )

        const t = ctx.locale.bind(NS)

        // 入口只留会话头这一个：中央栏的面板页与侧栏条目都不再注册，
        // 面板只从右上角按钮打开（见 task 03：入口只剩一个）。
        ctx.slots.inject('conversation.session.header.utilities', function () {
          return ctx.slots.register(
            {
              name: 'conversation.session.header.utilities',
              id: HEADER_ENTRY_ID,
              order: 20,
              label: function () {
                return t('panel')
              },
            },
            PanelButton,
          )
        })

        // 右侧抽屉挂在整页最上层：它自己贴屏幕右边浮出来，不占对话栏。
        ctx.slots.inject('shell.overlay', function () {
          return ctx.slots.register(
            { name: 'shell.overlay', id: DRAWER_ENTRY_ID, order: 20 },
            PanelDrawer,
          )
        })
      },
    }
  },
})
