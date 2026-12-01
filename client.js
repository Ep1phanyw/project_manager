/**
 * 项目面板的浏览器半 —— 手写、零构建，由 DSH 的模块加载器注册。
 *
 * 只做「摊开状态」与「替用户提交四处裁决」：数据与裁决都走宿主半的同源路由，
 * 这里不判定任何项目状态、不直接读文件系统。
 *
 * 样式走组件内注入的 <style> 而不是逐处内联：DSH 宿主对 <button>/<select>
 * 有一套自己的表单控件规则，内联边框会被它盖住（表现为深色硬边），
 * 类名 + !important 才能稳定收口，也才能在 :hover/:focus-visible 上做区分。
 */
window.__ModuleLoader__.load({
  id: 'dsh-project-manager-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'project-panel'
    const NS = 'projectPanel'
    const API = '/manager-panel'
    const POLL_MS = 2000
    /** 提交裁决的等待上限：卡住的请求不能让按钮永远按不动。 */
    const SUBMIT_TIMEOUT_MS = 15000
    /** 全局扫描工作区的间隔：只为点亮一个提示点，不必跟面板一样 2 秒。 */
    const WORKSPACE_POLL_MS = 5000

    const CSS = `
      .pp-page{height:100%;overflow-y:auto;box-sizing:border-box;padding:28px 32px 48px;
        color:var(--dsw-alias-label-primary,inherit);font:inherit}
      .pp-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:20px}
      .pp-title{margin:0;font-size:18px;font-weight:600;line-height:1.4}
      .pp-intro{margin:6px 0 0;font-size:13px;line-height:1.6;max-width:56em;
        color:var(--dsw-alias-label-secondary,inherit)}
      .pp-controls{display:flex;align-items:center;gap:8px;flex-shrink:0}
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
      .pp-row-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:currentColor}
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
      .pp-actions{display:flex;align-items:center;gap:8px;margin-top:10px}
      .pp-reason{width:100%;box-sizing:border-box;margin-top:8px;padding:8px 10px;border-radius:8px;
        font:inherit;font-size:12px;resize:vertical;min-height:56px;
        color:var(--dsw-alias-label-primary,inherit);
        background:var(--dsw-alias-bg-layer-2,transparent);
        border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 55%,transparent) !important}
      .pp-reason:focus{outline:none;border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 55%,transparent) !important}
      .pp-result{margin-top:8px;font-size:12px;line-height:1.6}
      .pp-ws-dot{display:inline-block;width:6px;height:6px;border-radius:50%;margin-left:auto;
        flex:0 0 auto;vertical-align:middle;background:var(--dsw-alias-state-warn-primary,#d97706)}
      .pp-candidates{display:flex;flex-direction:column;gap:8px;margin-top:10px}
      .pp-candidates .pp-line{align-items:center;justify-content:space-between;gap:8px;
        padding:6px 0;border-top:1px solid color-mix(in srgb,var(--dsw-alias-border-l1,rgba(128,128,128,.3)) 45%,transparent)}
      .pp-candidates .pp-line:first-child{padding-top:0;border-top:none}
      .pp-page details > summary{cursor:pointer}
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

    function useWaiting() {
      const [snapshot, setSnapshot] = React.useState({
        any: waitingStore.any,
        byPath: waitingStore.byPath,
      })
      React.useEffect(function () {
        const listener = function () {
          setSnapshot({ any: waitingStore.any, byPath: waitingStore.byPath })
        }
        waitingStore.listeners.add(listener)
        listener()
        return function () {
          waitingStore.listeners.delete(listener)
        }
      }, [])
      return snapshot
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

    function renderCriteria(criteria, retiredCriteria) {
      if (criteria.length === 0) return h('p', { className: 'pp-quiet' }, '还没有验收标准。')
      return h(
        'div',
        null,
        h('h2', { className: 'pp-section' }, '验收标准'),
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
            h('div', { className: 'pp-meta', style: { marginTop: 4 } }, '检查：' + item.check + ' · 覆盖：' + covering),
            item.pendingApproval
              ? h('div', { className: 'pp-problem' }, '这条的检查改过，还没被批准：派分与验收都会被挡住。')
              : null,
          )
        }),
        retiredCriteria.length > 0
          ? h('p', { className: 'pp-quiet', style: { marginTop: 8 } },
              '已退役的编号（不再使用，也不会被复用）：' + retiredCriteria.join('、'))
          : null,
      )
    }

    function renderParts(parts) {
      if (parts.length === 0) return h('p', { className: 'pp-quiet' }, '还没有计划。')
      return h(
        'div',
        null,
        h('h2', { className: 'pp-section' }, '部分'),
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
              'div',
              { className: 'pp-meta', style: { marginTop: 4 } },
              '证据 ' + part.evidence + ' · 依赖 ' + dependsOn + ' · 文件 ' + (part.files.join('、') || '无'),
            ),
            part.strayUnchecked
              ? h('div', { className: 'pp-warn' }, '越界：没查成（不是 git 仓库，或 git 跑不起来）')
              : part.stray.length > 0
                ? h(
                    'div',
                    { className: 'pp-warn' },
                    '越界改动：' + part.stray.join('、') + (part.strayUnreliable ? '（并行期间不可靠，仅供参考）' : ''),
                  )
                : null,
            reviewLines(part.review),
          )
        }),
      )
    }

    function renderApprovals(approvals) {
      // 空也要留着：区块整个消失，会让人以为「没有审批」和「面板没读」是一回事。
      const body =
        approvals.length === 0
          ? h('p', { className: 'pp-quiet' }, '还没有审批记录。')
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
        h('summary', { className: 'pp-section', style: { margin: 0 } }, '审批历史（' + approvals.length + '）'),
        body,
      )
    }

    function renderAcceptance(stage) {
      const lines = {
        none: '还没到收尾验收：全部部分通过之后才是这一步。',
        'needs-run': '所有部分都验收通过了，但项目还没交付 —— 现在真的跑一遍验收标准（用 manager_accept 记录结果）。',
        'pending-confirmation': '跑过了，结果在等你确认。',
        returned: '上一轮被打回了' + (stage.reason ? '：' + stage.reason : '。'),
        done: '已确认 —— 项目完成。',
      }
      return h(
        'div',
        { style: { marginTop: 20 } },
        h('h2', { className: 'pp-section' }, '收尾验收'),
        h(
          'div',
          { className: 'pp-card' },
          h('p', { className: 'pp-text' }, lines[stage.state] || lines.none),
          stage.summary ? h('p', { className: 'pp-text' }, '摘要：' + stage.summary) : null,
          evidenceLines(stage.evidence),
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
          return h('p', { key: key, className: 'pp-problem' }, problems[key])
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
      'approve-plan': { title: '等你批准计划', yesLabel: '同意，开始执行', noLabel: '打回' },
      unblock: { title: '有部分卡住了', yesLabel: '已处理，继续', noLabel: null },
      'confirm-part': { title: '等你确认', yesLabel: '确认完成', noLabel: '打回' },
      'confirm-acceptance': {
        title: '等你确认收尾验收',
        yesLabel: '确认，项目完成',
        noLabel: '打回',
      },
    }

    function gateText(decision) {
      if (decision.kind === 'approve-plan') {
        return (
          '这份计划包含 ' + decision.partsCount + ' 个部分，覆盖 ' + decision.criteriaCount +
          ' 条验收标准。批准之后就会开始派分；打回需要写理由。'
        )
      }
      if (decision.kind === 'unblock') {
        const many = (decision.candidates || []).length > 1
        return many
          ? '这些部分卡住了，派分会一直停着。处理完一个点一个「已处理」，并写一句怎么处理的。'
          : '这个部分卡住了，派分会一直停着。处理完点「已处理」，并写一句怎么处理的。'
      }
      if (decision.kind === 'confirm-part') {
        return decision.summary || '这个部分已产出材料，等你亲眼确认。'
      }
      return decision.summary || '收尾验收跑过了，等你点头。'
    }

    /** 当前该出现的裁决：宿主算好，这里只翻成一张卡。 */
    function gateSpec(detail) {
      const decision = detail.decision
      if (!decision) return null
      const key = decisionKey(decision)

      // 状态坏了（例如多个部分同时待确认）：照实说，不给按钮让人点一个错的动作。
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
            '宿主说有一件事等你裁决，但这一版面板不认识「' + decision.kind +
            '」：升级插件后再看，或者直接问模型。',
          evidence: [],
          only: true,
        }
      }

      const title =
        decision.kind === 'confirm-part'
          ? '等你确认：' + decision.partId + '「' + decision.title + '」'
          : copy.title

      return {
        key: key,
        title: title,
        text: gateText(decision),
        // 同时还有别的事在等：说一句，别让人以为点完这张就没事了。
        alsoWaiting: typeof decision.alsoWaiting === 'number' ? decision.alsoWaiting : 0,
        evidence: decision.evidence || [],
        candidates: decision.candidates || null,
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

      // 状态自相矛盾时只把话说清楚，不给按钮。
      if (spec.only === true) {
        return h(
          'div',
          { className: 'pp-card pp-gate' },
          h('h2', { className: 'pp-section', style: { marginTop: 0 } }, spec.title),
          h('p', { className: 'pp-text' }, spec.text),
        )
      }

      return h(
        'div',
        { className: 'pp-card pp-gate' },
        h('h2', { className: 'pp-section', style: { marginTop: 0 } }, spec.title),
        h('p', { className: 'pp-text' }, spec.text),
        spec.alsoWaiting > 0
          ? h('p', { className: 'pp-quiet' }, '另有 ' + spec.alsoWaiting + ' 件在等你')
          : null,
        evidenceLines(spec.evidence),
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
        result
          ? h(
              'p',
              { className: result.ok ? 'pp-result' : 'pp-result pp-problem' },
              result.ok ? result.text : result.problem,
            )
          : null,
      )
    }

    function renderDetail(detail, gate) {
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
          detail.project.goal ? h('p', { className: 'pp-text' }, detail.project.goal) : null,
        ),
        renderGate(detail, gate),
        renderCriteria(detail.criteria, detail.retiredCriteria),
        renderParts(detail.parts),
        renderApprovals(detail.approvals),
        renderAcceptance(detail.acceptanceStage),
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
            if (event.key === 'Escape') setOpen(false)
          }
          document.addEventListener('mousedown', onPointer)
          document.addEventListener('keydown', onKey)
          return function () {
            document.removeEventListener('mousedown', onPointer)
            document.removeEventListener('keydown', onKey)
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

      // 默认选最近有活动的那个工作区；用户选过之后就不再改它。
      React.useEffect(
        function () {
          if (chosen !== null || workspaces.length === 0) return
          setChosen(newestFirst(workspaces)[0].path)
        },
        [chosen, workspaces],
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
        function (action, key) {
          if (chosen === null || selected === null) return
          const target = selectionKey
          const token = ++submitToken.current
          // 只有「还是同一个项目、还是这一次提交」时，回来的结果才算数。
          const mine = function () {
            return token === submitToken.current && selectionRef.current === target
          }
          setGateBusy(true)
          setGateResult(null)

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
              reason: gateReason.trim(),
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

      return h(
        'div',
        { className: 'pp-page' },
        h('style', null, CSS),
        h(
          'div',
          { className: 'pp-head' },
          h(
            'div',
            null,
            h('h1', { className: 'pp-title' }, '项目面板'),
            h('p', { className: 'pp-intro' }, '一次项目的状态都摊在这里。判定仍归插件，这里只如实显示。'),
          ),
          h(
            'div',
            { className: 'pp-controls' },
            workspaces.length === 0
              ? null
              : h(
                  'label',
                  { className: 'pp-label' },
                  '工作区',
                  h(WorkspacePicker, {
                    workspaces: workspaces,
                    chosen: chosen,
                    waitingByPath: waiting.byPath,
                    onPick: function (path) {
                      setChosen(path)
                      setSelected(null)
                    },
                  }),
                ),
            h('button', { type: 'button', className: 'pp-btn', onClick: refreshNow }, '刷新'),
          ),
        ),
        renderBody({ workspaces, current, projects, selected, setSelected, detail, gate, onRetry: refreshNow }),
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
                    renderDetail(context.detail.payload, context.gate),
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
        gateSpec: gateSpec,
        gateText: gateText,
        waitingLabel: waitingLabel,
        hasWaiting: hasWaiting,
        scanPlan: scanPlan,
        anyWaiting: anyWaiting,
        awaitingByPath: awaitingByPath,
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
            return ctx.locale.register(NS, { zh: { panel: '项目面板' } })
          },
          'project_manager: panel dictionaries',
        )

        const t = ctx.locale.bind(NS)

        // 面板与侧栏条目共用一个 id：点条目就切到这一页。
        ctx.slots.inject('main', function () {
          return ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, Panel)
        })

        ctx.slots.inject('sidebar.panellist', function () {
          return ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 20,
              label: function () {
                return t('panel')
              },
              locale: NS,
            },
            PanelIcon,
          )
        })
      },
    }
  },
})
