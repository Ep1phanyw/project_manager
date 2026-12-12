# 发布前检查

## 0. 名字与包名

- **npm 包名**：`dsh-project-manager-plugin`（2026-11-25 用 `npm view` 查过：`project_manager` 现在返回 404，但那个名字太泛、且在别的生态里重名多；`dsh-project-manager-plugin` 更能被搜到）。
- **GitHub 仓库**：`Ep1phanyw/project_manager`（仓库名不动，`package.json` 的 `repository` 指回来即可）。
- **bundle id 必须等于包名**：`cordis.patch.yml` 里的 `id` 与 `name` 都是 `dsh-project-manager-plugin`。
- **改包名之后要重装**：profile 里记的是 `include:<包名>`，旧行读的仍是 `project_manager`，必须重装一次插件（`plugin_manager` 或 Plugins 页）。

## 0.5 怎么被人搜到

包名里已经带 `dsh`，再加两处标记：

| 位置 | 写什么 | 状态 |
| --- | --- | --- |
| **GitHub 仓库 Topics** | `dsh-plugin`（必须）、`deepseek-harness`、`dsh`、`cordis`、`ai-agent` | 已设置 |
| `package.json` → `keywords` | `dsh`、`deepseek-harness`、`dsh-plugin`、`cordis` 等 | 已设置 |

另外 GitHub 仓库描述目前是空的，建议填一句（搜索与市场卡片会用）。

## 0.6 进 dshmarket（DSH 内置插件市场）

**不是投稿给市场，是给精选列表提 PR。** 市场只允许安装列表内的来源——不进这份列表，市场里搜不到、也装不了。

目标仓库：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin>

### 提交形态（2026-11 实测）

一个 PR 只加**一个 YAML 文件**：`data/plugins/<owner>__<repo>.yml`。两个 README 由脚本生成，**不要手改**。

```yaml
url: https://github.com/Ep1phanyw/project_manager
name: Ep1phanyw/project_manager
category: workflow
description:
  en: 'Project orchestration for DSH: splits work into parts run by independent subagent conversations, and verifies each part by executing checks itself — command exit codes and artifact assertions — with user-only approval and a final full rerun.'
  zh: 把一次交付拆成若干部分，交给独立上下文里的子对话并行完成；验收由插件亲自执行检查（命令退出码与产物断言），计划批准与收尾点头只归用户，收尾会全量重跑一遍。
```

- `description.en` 必填；评审会**对着源码核**描述里的每一句，别写「N 个工具」这类数字除非对得上。
- 可选 `icon:`（GitHub 托管的 png/jpg/webp，约 96px）、仓库内 `screenshots.json`（1–8 张）。
- 一个 PR 最多 3 条；我们只提 1 条。

### 收录门槛

1. `package.json` 声明 `dsh.bundle`（我们通过 `dsh.bundle.patch` 满足）
2. 做的事和那行描述一致
3. 分类对（`workflow`）
4. 有维护

CI 还会查：条目数、manifest、**仓库年龄 ≥ 1 天**、awesome-lint 与站点构建。评审可能打 `held: author` 让你改描述——改同一分支即可，不用重开 PR。

**已提交**：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/18772>（2026-11-25，分支 `Ep1phanyw:add-dsh-project-manager-plugin`，只加了一个 YAML 文件）。

### npm 与市场的关系

npm 发布**不是收录前提**，但发布后市场能显示下载量、安装也免掉 `allowBuilds` 构建授权这一步。发布后映射自动从 registry 采集（要求包的 `repository` 指回本仓库），条目里不用写任何 npm 字段。

## 1. 本地必须全绿

```
node scripts/check.js     # 32 个模块都能加载
node test/run.js          # 599 条用例
node scripts/pack-check.js # 打包清单自检
```

## 2. 看一眼真正会被打包的东西

```
npm pack --dry-run
```

确认列表里**没有** `test/`、`scripts/`、`.scratch/`、`docs/` —— 包的内容就是
`index.js`、`client.js`、`lib/`、`skills/`、`cordis.patch.yml`、`LICENSE`、`THIRD-PARTY-NOTICES.md`，
再加上 npm 无论如何都会带上的 `package.json` 与 `README.md`（所以列表里比上面多两项是正常的）。

## 3. 版本

当前 `0.8.1`。0.8.0 → 0.8.1 是兼容性确认（确认在 DSH 0.3.0-rc.1 上可用；无行为变化。0.x 阶段：行为变化跳 minor，修 bug 跳 patch，不承诺兼容）。`engines.dsh` 不动，仍是 `>=0.2.3-alpha.2 <0.4.0`。

**0.8.1 发布说明**（这一版只做兼容性确认与文档同步；GitHub Release 正文抄这一节即可）：

- **兼容 DSH 0.3.0-rc.1**：在 0.3.0-rc.1 上核对过插件加载、七个 `manager_*` 工具注册、面板只读路由（`/manager-panel/projects`、`/manager-panel/doctor`、`/manager-panel/awaiting`）、会话头按钮与右侧抽屉两个客户端槽位、五个随包技能注册，以及 `sessionController.prompt`、`sessionQuery.filterSessions`、`subagents.startActivation`、`workingDirectory.ensure`、`webServer.register` 等宿主接口：都在，行为不变。
- **自检清单**：`/manager doctor` 的「已验证清单」加入 0.3.0-rc.1；清单外的版本照旧按运行时能力探测，不按版本号猜接口。
- **兼容性**：`engines.dsh` 范围不变（`>=0.2.3-alpha.2 <0.4.0`），0.2.3-alpha.2 上照常可用；`格式：2` 不升，没有状态字段或迁移路径变化。
- **文档**：README 上手要求写明已验证版本与兼容性口径；自检报告与发布说明同步。

**0.8.0 发布说明（历史）**（这一版把裸 `/manager` 改成新建项目的入口；GitHub Release 正文抄这一节即可）：

- **裸 `/manager` = 新建项目**：不带参数的 `/manager` 不再看状态，而是把「新建项目引导」排进当前会话 —— 模型先看一眼工作区现状（已有项目与地图、git、约定文件），再用提问框问需求：大而模糊走 wayfinder 画地图，小而清楚直接问目标与验收标准；做完一步停下等你，最后 `manager_start` 立项 + `manager_plan` 交计划。任何会话都这样，工作区里已有项目也不拦。
- **已有项目先提一句**：工作区里有项目时，回话与引导里先点出「已有 N 个项目：…」，说明它们是别的项目、不拦这次新建；想看旧的用 `/manager status` 或 `/manager <项目名>`。
- **看状态改走 `/manager status`**：`/manager status` 与 `/manager <项目名>` 照旧显示阶段、目标、逐条验收标准、审批记录与每个部分的状态；没有项目时只回一句「这个工作区还没有项目；敲 `/manager` 开始建一个」，不再排流程。
- **地图不再由裸 `/manager` 接着解**：裸 `/manager` 只把工作区里已有的地图提一句、不擅自接着解；要接着解某一张，用 `/manager <项目名>` 按名字指定。原来的「多张地图列出来让你挑」「一张地图就自动接着解」随裸入口一起退场；`/manager <项目名>` 对上一张还没立项的地图时仍是「接着解」短引导。
- **其它关键字不变**：approve / reject / confirm / decline / resolve / accept / abandon / criteria / migrate / contract / approve-criteria / doctor 与 `/manager <项目名>` 全部照旧；任何一次 `/manager` 调用仍会武装本会话。
- **兼容性**：`格式：2` 不升；没有新增状态字段与迁移路径；`engines.dsh` 范围不变。刷新页面或重载插件即可生效。

**0.7.0 发布说明（历史）**（这一版把项目面板搬到会话头按钮 + 右侧抽屉）：

- **会话头入口**：会话头右侧工具位多了「项目面板」按钮，图标沿用原来侧栏那枚窗口图标；点一下从屏幕右边滑出面板，再点一下收起。有东西等你裁决时按钮上带一个小圆点（与列表、工作区下拉里的标记同源：后台每 5 秒问一次宿主「哪些工作区有项目在等」）。
- **右侧覆盖式抽屉**：抽屉贴屏幕右边、满高、宽 `min(720px, 92vw)`、内部自滚；背景用页面底色（`--dsw-alias-bg-base`），不另加白底与左侧分隔线。它 portal 到 `document.body`、顶部从窗口标题栏下方（`var(--dsh-frame-chrome-top)`）开始 —— 所以和顶部标题栏视觉一致，也不挤对话宽度。里面还是原来那套完整面板：工作区切换、项目列表、详情、四张裁决卡、五个维护动作与只读自检抽屉。
- **三种关闭方式**：标题行的「关闭」、点抽屉外的透明遮罩、按 Esc，三条路走同一个 `closeDrawer`；打开时焦点直接落到「关闭」，`prefers-reduced-motion` 下不滑入。
- **入口只剩一个**：侧栏原来的「项目面板」条目与中央栏的面板页都删掉了，面板只从右上角按钮打开；`/manager` 的十三个关键字照旧是兜底入口。
- **工作区默认当前会话**：抽屉首次打开时选当前会话所在的那个工作区；认不出（或它已经不在列表里）就退回原来的「最近有活动」，并在抽屉标题下明说。
- **标题栏那组按钮盖不住**：右上角 `— ⧉ ✕` 是 Electron 原生 `titleBarOverlay`，网页层盖不住（任何 z-index 都不行）。本版按「视觉一致」交付，想看干净界面可以自己 F11 全屏。
- **兼容性**：`格式：2` 不升；宿主侧路由、写动作与判定都没变，面板仍是「第二个调用者」（见 ADR-0004 / ADR-0009）；`engines.dsh` 范围不变。刷新页面即可用上新客户端半。

**0.6.0 发布说明（历史）**：

- **裁决通知与自动续跑**：任何一次**成功的用户裁决**之后，插件给当前主对话排一条队列消息，一句话说清「用户刚做了什么、请接着做什么」，例如「用户刚在面板里确认了部分 P1（项目 demo）：请继续……」。命令路径直接发回调用会话；面板路径按工作区找最近活跃的主对话会话，**找不到、或排不进去就静默退回「待通知」** —— 记到项目目录的 `.notice`，模型下一次 `manager_*` 工具结果开头带回并清掉。通知只唤醒、不改变裁决；模型自己调的工具不触发；通知里不塞需要用户再回答的问题。
- **打回理由回传**：打回一个「待确认」的部分时写的理由原话，下一次重派这个部分时**原样**进子对话的提示词，与「上一轮这里没过」的检查明细并列，两者都有就都写。
- **逐部分确认**：命令支持带编号 —— `/manager confirm [P编号] [说明]`、`/manager decline [P编号] [理由]`；多个部分同时待确认时逐条列编号与材料、要求带编号一次处理一个（不再是「记录坏了」的死路），只剩一个时不带编号照旧。面板上每个待确认的部分各一张卡，各自带确认 / 打回按钮，提交时把部分编号原样交给宿主。
- **接口先讲清**：派分提示词要求子对话开工前先在架构轴写一条以「接口：」开头的草案（谁在调、入参 / 返回 / 错误 / 顺序），收工再写一条以「接口变化：」开头的回答（变深 / 变浅 / 没变，并给理由）。报 `done` 却缺任一条算「回报不合规」、可以重试；仍落在 `parts.md` 的 `### 审查`，不新增状态文件格式，旧记录照读照验收。
- **兼容性**：`格式：2` 不升；没有这两条接口记录的旧项目照常打开与验收；旧项目里没做完的部分重新派分时按新协议走；`engines.dsh` 范围不变。

**0.5.0 发布说明（历史）**（按当时的改动顺序；同一份正文存在 `.scratch/release-notes-0.5.0.md`，`.scratch/` 不入库，是给 GitHub Release 用的稿件）：

- **流程换轨**：建项目第一步从对话式访谈换成 wayfinder —— 把「要往哪走」画成 `.scratch/<名字>/map.md` 加一串决定工单 `.scratch/<名字>/decisions/NN-*.md`，一次会话解一张，解到「够 to-spec 写出 spec」为止，再交给 to-spec → to-tickets。随包的 `grill-with-docs` 退役（正文与两条注册都删掉）。
- **两个审查技能随包**：`improve-codebase-architecture` 与 `code-review` 随包分发、只给用户手动调用（别名 `project-manager-architecture` / `project-manager-review`），不进建项目流程；子对话的审查要点（架构扫描、两轴自审、12 条坏味道、固定点）内联进每份派分提示词。
- **会话武装**：插件只认 `/manager` —— 任何一次 `/manager` 调用都武装本会话；没武装的会话里七个 `manager_*` 工具一律被拒，并提示先在本会话运行 `/manager`。武装按会话记、只在插件进程内，新会话与 DSH 重启要重新跑；面板与侧栏圆点不受限。`/manager` 输出「本会话已武装」，`doctor` 报技能分类（流程 / 独立）与武装状态。
- **审查协议**：子对话报「完成」必须交三段审查（架构 / 标准 / 规格），每条带文件位置；缺段或位置写不清判「回报不合规」、可以重试。审查落进 `parts.md` 的 `### 审查`，只记录、不参与验收判定；重试轮会带上上一轮审查。
- **地图感知**：`/manager` 认得出工作区里画了一半的地图 —— 一张就进「接着解」短引导，多张按最后改动时间列出来让用户用 `/manager <项目名>` 指定；插件不读 `decisions/`、不报进度，面板也不显示地图。
- **面板全覆盖**：详情页「更多操作」收下放弃项目、重开验收标准、重新钉契约、单独批准某条检查、迁移旧格式五个写动作，顶部加只读「自检」抽屉；13 个 `/manager` 关键字全留作兜底；面板文案改成大白话（行话出现就紧跟一句人话解释）。新决定记在 ADR-0009。
- **提问协议**：所有要用户输入的场合都走 `ask_user_question`（一轮 3–6 题、推荐项排第一并标「推荐」、允许自定义）；验收标准先问「哪些算做完」再逐条问「怎么核对」；没有选择框的环境退回编号问题清单，不报阻塞。
- **兼容性**：`格式：2` 不升；`### 审查` 是可选小节，旧记录照读成三轴空、不回填；旧项目重新派分时按新协议走；没有新增迁移路径。

## 4. CI

`.github/workflows/ci.yml` 在 PR 与 push 到 `main`/`master` 时跑 Node 22 与 24，三个检查同上。**已实际跑过且全绿**（2026-11-25 的 5 次 push 都是 success）。

## 5. 发版（需要 npm 凭据，人来做）

```
npm login
npm publish --access public
```

发布之后**不要相信 `+ name@version` 那行**：

1. 查 `https://registry.npmjs.org/dsh-project-manager-plugin`：`dist-tags.latest` 必须等于 `package.json` 里的版本（当前 0.8.1），`dist.tarball` 能下载。
2. 在干净 profile 里真装一遍：`dsh plugin --profile test add dsh-project-manager-plugin`。
3. 新包名可能先留一个 `0.0.0-stage` 占位壳；国内镜像还可能把旧壳当 `latest`（`registry.npmmirror.com`），必要时让它重新抓取：`curl -X PUT https://registry.npmmirror.com/dsh-project-manager-plugin/sync`。

## 已知的未验证项

- `engines.dsh` 的范围只在 0.2.3-alpha.2 与 0.3.0-rc.1 上跑过 —— 上界 `<0.4.0` 是声明，不是实测；清单外的版本靠运行时能力探测而不是版本号来工作，能不能用看 `/manager doctor` 的能力清单
- 测试只在 Windows 上跑过；CI 跑的是 Linux（Node 22 / 24）且已绿
- git 快照只在少数真实仓库上验证过
- 没有对「DSH 升级后插件能不能装上」做过回归；`/manager doctor` 只能事后告诉你缺了什么
- 改包名之前装过的 profile 不会自动迁移，需要重装
