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
node test/run.js          # 730 条用例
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

当前 `0.9.2`。0.9.1 → 0.9.2 是 **DSH 0.4.0-rc.2 兼容**加一项新建项目引导改动：0.4 把工作区目录挪进默认环境（`Workspace.path` 移除），插件改用 `registry.environments.mainDirectory(defaultEnvironmentId)`；0.4 移除子代理的 `outputSchema` / `structured`，插件改为解析子对话最终助手文本里的 JSON 报告；`engines.dsh` 扩到 `>=0.2.3-alpha.2 <0.5.0`，`VERIFIED_VERSIONS` 加入 `0.4.0-rc.2`。`格式：2` 不升，没有新增迁移。**0.9.2 在 0.4.0-rc.2 上真实验过 doctor 与 awaiting（重载插件后）；子对话回报按 0.4 类型契约核对 + 单测，没有重新派分真实子对话；0.9.0 的 rc.5 真实补跑结论仍保留。**

**0.9.2 发布说明**（GitHub Release 正文抄这一节即可；验证范围与未验证项见本节末尾与下方「已知的未验证项」）：

- **DSH 0.4.0-rc.2 兼容**：`engines.dsh` 从 `<0.4.0` 扩到 `>=0.2.3-alpha.2 <0.5.0`，`VERIFIED_VERSIONS` 加入 `0.4.0-rc.2`；`/manager doctor` 在 0.4.0-rc.2 上报「当前版本在清单里」。只实测了 rc.2，`0.4.0` 正式版不写进清单；`格式：2` 不升、没有新增迁移。
- **工作区目录**：DSH 0.4 的 `Workspace` 不再带 `path`，目录改由默认环境给出。插件改用 `registry.environments.mainDirectory(defaultEnvironmentId)` 取主目录（旧版 `path` / `root` / `dir` 仍兼容），并显式抄出可能为原型 getter 的 `title`。修复 `/manager-panel/awaiting` 在 0.4 上返回空清单的问题：侧栏提示点与面板「哪些工作区有东西在等」恢复，0.4.0-rc.2 上已真实返回 9 个工作区（路径与标题正确）。
- **子对话回报**：DSH 0.4 移除了 `SubagentStartRequest.outputSchema` 与 `SubagentResult.structured`。插件不再传 `outputSchema`；先检查 `stopReason`（非 `completed` 不读 `output`），再从 `result.output`（`ContentBlock[]`）取 `text` 块，解析其中的 JSON 报告 —— 纯 JSON、```` ```json ```` 代码块、前后带说明都能认；解析后仍走原来的 `checkReport` 语义校验。旧版 `structured` 对象保留兼容。派分提示词改为要求子对话**收工时把报告直接作为最后一条助手消息**发回。
- **新建项目引导**：工作区已有项目时，主对话先读已有项目文档（`.scratch/<项目名>/` 下的 `map.md` / `spec.md` / `plan.md` / `project.md` / `acceptance.md`，有哪个读哪个；项目多时只看与这次新建相关的），**不通读代码**；没有项目时也提醒只读需要的文件。`/manager` 的短回话与 README 同步；这是提示词层面，插件不会主动把文档塞进上下文。
- **验证**：`node test/run.js` **730/730** 全绿（本地 Node v24.15.0）；`node scripts/check.js && node scripts/pack-check.js` 退出码 0。真实 0.4.0-rc.2 安装（2026-12-30，Windows；DSH 运行时 Node 24.22.3 / Electron 44.11.5）上，禁用/启用插件行重载后：`/manager-panel/doctor` 报「DSH 版本：0.4.0-rc.2」「期望范围：>=0.2.3-alpha.2 <0.5.0」「已验证清单：…、0.4.0-rc.2　—— 当前版本在清单里」「能力齐全」；`/manager-panel/awaiting` 从空清单恢复为 9 个工作区。**子对话回报没有在 0.4.0-rc.2 上重新派分真实子对话**：按 0.4 的 `SubagentResult` / `SubagentStartRequest` 类型契约核对，并用单测覆盖 `childRunner` 的入参与解析（本会话未武装、没有已批准项目）。0.9.0 在 rc.5 上的真实补跑结论保留，0.9.2 没有重跑它。逐项证据见 [docs/verification/0.9.2-dsh-0.4.md](docs/verification/0.9.2-dsh-0.4.md)。

**0.9.1 发布说明（历史）**（0.9.1 只做项目面板折叠展示）：

- **长说明默认折叠**：项目目标、面板与区块导语、裁决卡和「更多操作」的说明默认只露约 3 行；内容真的超过 3 行才出现「展开全文 ▾」，点开看全文，底部「收起 ▴」恢复。展开状态按块独立保存，每 2 秒轮询刷新时不会自动收起；说明原文不删改。
- **AC / P / 收尾卡片**：AC 卡的编号 + 标准正文、P 卡的编号 + 标题 + 状态 + 重试次数、收尾区块的标题与当前状态行始终可见；卡片正文（AC：「怎么核对」+ 检查声明；P：证据 + 最近一次检查 + 审查；收尾：摘要 + 证据 + 重跑检查 + 整体核对）整块默认约 3 行，每张卡一个下箭头。警告 / 报错（缺声明、待批准、越界、作废旧结果）留在折叠外，始终可见。
- **其它**：`/manager status`、`/manager doctor`、命令与工具行为不变；`格式：2` 不升、无迁移；`package.json` 版本升到 0.9.1；`engines.node` 仍 `>=22`，`engines.dsh` 仍 `>=0.2.3-alpha.2 <0.4.0`。0.9.0 的 rc.5 真实补跑与 `VERIFIED_VERSIONS` 不变。
- **验证**：`node test/run.js` 727/727 全绿；`node scripts/check.js && node scripts/pack-check.js` 退出码 0；真实项目面板里点开 / 收起（说明、AC、P、收尾）已验过。0.9.1 只改客户端展示，未重新做 rc.5 全流程补跑，沿用 0.9.0 的结论。

**0.9.0 发布说明（历史）**（GitHub Release 正文抄这一节即可；验证范围与未验证项见本节末尾与下方「已知的未验证项」）：

- **检查声明**：每条命令 / 产物检查必须写 `proves`（证明了什么）与 `notProves`（没证明什么）两项声明；判断型标准必须只写 `lookFor`（请你看什么）。声明单行、去首尾空白后非空、最多 300 字；缺项、半套、重复、类型不符、换行、超长，在立项、计划批准、单条批准与读文件时都被拒绝并点名是哪条 AC（整体核对同理）。插件**只校验结构，不评语义好坏**：不比较是否与标准同义、不判断 `notProves` 是否充分、不评分、不自动补默认声明；是否说清楚由用户批准时判断。
- **批准与失效**：声明原文是检查定义的一部分，进入该条检查的指纹（`## 标准`）。改检查或任一声明，该条变成待批准，派分与验收被挡，直到用户经 `/manager approve-criteria` 单独批准（批准前先摊开新的声明原文）；只改一条不影响其余检查的批准。重新批准后，按旧检查 / 旧声明验收通过或用户确认过的部分标成「需重验」，正在等用户确认的部分与待确认的收尾结果作废、不能再确认 —— 必须重新派分 / 重跑并产出与当前声明一致的新结果。旧结果留在历史里，带旧声明快照。旧检查（一条声明都没写）在 0.8.1 下的规范化指纹保持不变，升级本身不会把旧批准判成「检查变了」。
- **整体核对**：`manager_start` 的 `verify` 是一个项目级命令检查对象（`command` + `proves` + `notProves`，不占 AC 编号），不再收裸命令字符串。它随计划批准一起生效；改它的命令或任一声明（含删掉 / 新加）会让计划批准失效、退回待重新批准计划，`/manager approve` 重批只重钉整体核对、不重置 AC 检查批准与需重验时间；整体核对不能走 `approve-criteria`。收尾验收时由插件自己执行（退出码固定按 0 判），结果与当时两项声明一起保存、展示，不冒充 AC 检查。旧项目只有命令的整体核对照读，标旧检查，补写声明并重批前挡验收 / 收尾。
- **旧项目补齐**：`格式：2` 不升，没有新增迁移。旧检查可看、已批准计划下照常派分，但验收、收尾、计划批准与单条批准被挡住并点名，直到主对话在 `acceptance.md` / `project.md` 补写声明、用户批准；不能靠旧项目「没写 `## 标准` 就全部已批准」的宽容读法跳过带声明检查的批准。旧记录没有声明快照照读并标「旧记录未保存检查声明」，不回填、不拿当前声明重新解释。
- **证据快照**：每个部分每次验收（通过、不通过、待确认都算）都在 `parts.md` 的每条检查下写当时声明的 `[声明]` 行；收尾验收另在 `acceptance-run.md` 写 `### 整体核对` 一段（命令、结果、两项声明）。快照由插件从已批准的定义抄，不取自子对话回报或用户文本；之后改声明，旧记录仍显示旧快照。失败时照写「当时打算证明什么」，并明说本次没有证明它；判断型只写「请你看什么」，不冒充机械通过。
- **展示**：`/manager status`、待批准计划材料、`/manager approve-criteria` 回话、待确认 / 收尾确认卡、面板详情、最近一次检查、`manager_verify` 结果都把检查声明原文摊出来；计划批准卡写明「同意计划 = 同意每条检查及其声明」；旧检查、旧记录、作废结果各有明确标注且命令与面板说法一致（统一走 `lib/checks.js` 的结果视图）。
- **doctor 同名技能误报**：`/manager doctor` 不再拿 `modelInvocable:false` 当「被本机同名技能盖住」的证据（插件自己注册的条目也是这个值）。改为按 `skills.list` 实际胜出的条目、provider / 来源与正文确认：插件 runtime 注册商标原名胜出时报告「胜出」；真被别的来源盖住时点名来源；拿不到来源 / 正文就拿不准说「判断不了」，不下结论。原名对模型不可调用、带前缀别名可用、流程正文走 `manager_flow_skill` 的行为都不变；README 仍推荐带前缀别名。
- **DSH 0.3.0-rc.5 兼容与真实补跑（2026-12-24 通过）**：补跑目标原为 0.3.0-rc.4；本机安装在 2026-12-23 自动更新到 **0.3.0-rc.5**，rc.4 已不可复现 —— 0.9.0 没有在 rc.4 上补跑，rc.4 不写进已验证清单。在 rc.5 上真实跑过（真实 Standard 主会话 + `acceptance-credibility` 项目；用户接受沿用既有会话与项目，不是新会话 + 一次性工作区）：`/manager doctor`（命令被发现、handler 执行、会话武装生效；同名技能诊断报插件 runtime 注册的原名「胜出」）、`/manager status`（多项目工作区按设计提示「请指定一个」，`/manager acceptance-credibility` 21:11:36 成功读出项目状态、声明与快照）、`/manager approve acceptance-credibility`（20:50:04 成功，批准改后的 AC-5 与整体核对）；`manager_run` 真实 spawn 子对话（P3/P4/P7）+ `outputSchema` 结构化回报、`manager_verify` 真实执行检查并写入声明快照、立项 / 计划批准材料与声明；**rc.5 面板同源 `POST /manager-panel/gate` 写动作四次**（20:29:37 批准计划、20:30:19 解除 P7 阻塞、20:31:48 重开验收标准、21:08:00 解除 P7），root 都收到「用户刚在面板里…」的 `sessionController.prompt` 通知（`sessionQuery.filterSessions` 找到主对话，无 `.notice`）；用户授权后 root 用 CUA 真实点击会话头「项目面板」按钮打开抽屉并截图（当前工作区 `plugin`、项目 `acceptance-credibility`、AC-1 声明原文可见），并在真实 `/` 候选菜单里逐条看到 5 个原名 + 5 个 `project-manager-*` 别名共 10 条技能。整体核对 `node test/run.js`（带 `proves` / `notProves` 两项声明）已随计划批准（`34b385886f42a95b`），在项目收尾验收（`manager_accept`）中由插件真实执行并写 `### 整体核对` 快照，再由用户确认收尾；这是补跑清单的最后一个真实动作，失败则撤回 rc.5 的已验证声明。**未取得 / 未实测**：`plugin_manager` 的 bundle / plugin 行因权限不足未取得（不拿它当 active 证据）；Chat preset 未实测（`manager_*` 不可见来自 DSH rc.2 升级指南）。逐项状态、证据原文、截图路径与残余未验证项见 [docs/verification/0.9.0-real-rerun.md](docs/verification/0.9.0-real-rerun.md)。
- **文档**：README（检查声明、旧项目、快照、已验证版本、Node 下限、Chat preset 提示、同名技能说明、0.9.0）、`docs/state-files.md`（新字段、旧文件容错、快照、整体核对、批准失效）、CONTRIBUTING（新规则与测试）、GLOSSARY（Check claim / Overall check / Evidence snapshot / Needs reverify）、ADR-0010（并在 ADR-0008 加指针）与本发布说明同步。`engines.dsh` 保持 `>=0.2.3-alpha.2 <0.4.0`；`engines.node` 仍 `>=22`（README 写明运行 DSH 0.3.0 宿主还要满足宿主的 `^24.22.3 || >=26.13.1`）；DSH 0.3.0-rc.2 起内置 Chat preset 只暴露网页工具，跑 `manager_*` 要用 Standard 模式或等价 preset。

### 0.9.0 真实补跑记录

**状态：真实补跑逐项通过（2026-12-24 21:11 冻结）；`0.3.0-rc.5` 已写入 `VERIFIED_VERSIONS`。** 2026-12-24 在自动更新后的真实安装 **DSH 0.3.0-rc.5**（原定 rc.4；rc.4 已不可复现）上，用户在真实 Standard 主会话 19:48:50 执行 `/manager doctor`：命令被发现、handler 执行，输出「DSH 版本：0.3.0-rc.5」「能力齐全」「同名优先级：插件 runtime 注册的 wayfinder、to-spec、to-tickets 胜出」「本会话已武装（2026-12-24T11:48:50.235Z）」。`/manager status` 在多项目工作区按设计提示需指定项目（`/manager <项目名>` 才是读某一个项目）；按文档运行 `/manager acceptance-credibility`，21:11:36 成功读出项目状态、声明与快照。20:29–20:31 与 21:08 用户（或用户授权 root）经真实面板（同源 `POST /manager-panel/gate`）点了四次写动作——批准计划、解除 P7 阻塞、重开验收标准、再解除 P7——root 都收到「用户刚在面板里…」的通知（`sessionController.prompt`，`sessionQuery.filterSessions` 找到主对话，无 `.notice`）；20:50:04 `/manager approve acceptance-credibility` 成功，批准改后的 AC-5 与新增的整体核对（`node test/run.js`，批准 `34b385886f42a95b`）。同一会话当天经 `manager_run` 真实 spawn 子对话（P3/P4/P7 等）、`outputSchema` 结构化回报、`manager_verify` 真实执行检查并写入声明快照；root 经用户授权的 CUA 真实点开会话头「项目面板」抽屉并截图，在真实 `/` 候选菜单里逐条看到 5 个原名 + 5 个别名共 10 条技能。**收尾验收（`manager_accept` 重跑 AC 检查与整体核对 `node test/run.js`、写 `### 整体核对` 快照，再由用户确认收尾）是同一项目验收流程的下一步**（P7 通过后立即执行）；若它失败或用户不确认，撤回 rc.5 的已验证声明。本轮用的是重启后的既有 Standard 会话 + `acceptance-credibility` 项目，不是新 Standard 会话 + 一次性工作区（用户接受）。逐项证据、原文与截图路径见 [docs/verification/0.9.0-real-rerun.md](docs/verification/0.9.0-real-rerun.md) 与 `.scratch/acceptance-credibility/verification/`。

**0.8.1 发布说明（历史）**（这一版只做兼容性确认与文档同步；GitHub Release 正文抄这一节即可）：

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

`.github/workflows/ci.yml` 在 PR 与 push 到 `main`/`master` 时跑 Node 22 与 24，三个检查同上。**已实际跑过且全绿**。0.9.0 的提交 `28bdd67` 与 0.9.1 的提交 `b2a845d` 在 CI 的 Linux / Node 22、24 矩阵上通过；0.9.2 的提交在推送后由同一矩阵验证，发布前以 CI 结果为准。

## 5. 发版（需要 npm 凭据，人来做）

```
npm login
npm publish --access public
```

发布之后**不要相信 `+ name@version` 那行**：

1. 查 `https://registry.npmjs.org/dsh-project-manager-plugin`：`dist-tags.latest` 必须等于 `package.json` 里的版本（当前 0.9.2），`dist.tarball` 能下载。
2. 在干净 profile 里真装一遍：`dsh plugin --profile test add dsh-project-manager-plugin`。
3. 新包名可能先留一个 `0.0.0-stage` 占位壳；国内镜像还可能把旧壳当 `latest`（`registry.npmmirror.com`），必要时让它重新抓取：`curl -X PUT https://registry.npmmirror.com/dsh-project-manager-plugin/sync`。

## 已知的未验证项

- `engines.dsh` 的已验证范围目前到 0.2.3-alpha.2、0.3.0-rc.1、0.3.0-rc.5（0.9.0 真实补跑）与 0.4.0-rc.2（0.9.2 在真实安装上验过 doctor / awaiting；子对话回报为 0.4 类型契约核对 + 单测）—— 上界 `<0.5.0` 与 `0.4.0` 正式版是声明，不是实测；清单外的版本靠运行时能力探测而不是版本号来工作，能不能用看 `/manager doctor` 的能力清单
- **0.9.0 的真实补跑在 DSH 0.3.0-rc.5 上逐项通过（2026-12-24），详见 [docs/verification/0.9.0-real-rerun.md](docs/verification/0.9.0-real-rerun.md)**。补跑目标原为 0.3.0-rc.4，本机安装已自动更新到 **0.3.0-rc.5**，rc.4 不可复现；0.9.0 没有在 rc.4 上补跑，rc.4 不在已验证清单里。补跑沿用既有 Standard 会话与 `acceptance-credibility` 项目（用户接受，不是新会话 + 一次性工作区）；收尾验收（`manager_accept`）的整体核对执行与用户最终确认已于 2026-12-24 完成；`plugin_manager` 的 bundle / plugin 行未取得；Chat preset 未实测。只在本轮完成的范围内记录证据，不扩成整个 0.3 系列的保证。
- rc.3→rc.4、rc.4→rc.5 的升级指南在安装里缺段，包内也没有 changelog；rc.5 上的结论只来自已完成的运行时实测与源码核对，不等于官方保证。
- `plugin_manager` 的 bundle / plugin 行若仍因权限拿不到，就不写成已核对；active 由工具注册、路由、客户端槽位与运行时行为证明。
- Chat preset 下 `manager_*` 不可见来自 DSH 的 rc.2 升级指南（内置 Chat 只留网页工具）；0.9.0 的本轮补跑使用的是 Standard 会话，未在 Chat 模式实测。
- 测试只在 Windows 上跑过；CI 跑的是 Linux（Node 22 / 24）且已绿
- 0.9.0 与 0.9.1 的自动化测试在本机 Windows / Node v24.15.0 上跑过（727 条全绿）；0.9.2 在本机 Windows / Node v24.15.0 上跑过（730 条全绿）。0.9.0 的提交 `28bdd67` 与 0.9.1 的提交 `b2a845d` 在 CI 的 Linux / Node 22、24 矩阵上通过；0.9.2 的提交在推送后由同一矩阵验证。
- 0.9.1 只改项目面板的折叠展示；没有重跑 rc.5 的完整真实补跑，沿用 0.9.0 的已确认结论。
- 0.9.2 在 0.4.0-rc.2 上没有重新派分真实子对话（本会话未武装、没有已批准且可派分的项目）；`childRunner` 的 0.4 形状与解析由单测 + `SubagentResult` / `SubagentStartRequest` 类型契约核对覆盖。0.9.2 也没有在 0.4.0-rc.2 上重跑完整项目流程或面板写动作 + 通知；真实运行证据只有重载后的 `/manager-panel/doctor` 与 `/manager-panel/awaiting`。详见 [docs/verification/0.9.2-dsh-0.4.md](docs/verification/0.9.2-dsh-0.4.md)。
- git 快照只在少数真实仓库上验证过
- 没有对「DSH 升级后插件能不能装上」做过回归；`/manager doctor` 只能事后告诉你缺了什么
- 改包名之前装过的 profile 不会自动迁移，需要重装
