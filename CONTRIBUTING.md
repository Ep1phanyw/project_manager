# 参与开发

## 环境

```sh
node --version   # >= 22
```

插件零运行时依赖，不需要 `npm install`。

## 跑检查

```sh
node scripts/check.js     # 每个模块都能加载（改动后第一时间跑它）
node test/run.js          # 全部用例，一个进程跑完
node scripts/pack-check.js # 打包清单自检
```

`node --test` 不要直接用在多文件上：它会为每个测试文件开子进程，在受限环境里会被拒绝。
用 `node test/run.js` 就一个进程跑完。

## 代码结构

| 文件 | 负责什么 |
| --- | --- |
| `index.js` | 宿主半入口：注册命令、工具与随包技能，建会话武装表，把会话接到状态机上（178 行，只剩接线） |
| `lib/command.js` | `/manager` 命令：裸入口（新建项目）与十三个关键字的分派与回话（确认 / 打回可带 P 编号）；**唯一的武装入口**——任何一次调用都先武装本会话，再分派 |
| `lib/tool-defs.js` | 七个工具的 schema、名字、输出契约与注册适配器（模型看到的契约）；武装闸门在这里（未武装会话一律拒绝），「待通知」也在结果开头带回 |
| `lib/host.js` | 平台适配器：子对话、git 快照与派分前固定点、来源校验、读文件、写日志、**裁决通知与「待通知」**、面板路由、自检装配、会话武装、地图探测、引导与技能注册 |
| `client.js` | 浏览器半：会话头右侧的「项目面板」按钮与右侧抽屉式面板（手写、零构建） |
| `lib/project-state.js` | 状态机与校验器（本项目的心脏），以及每个部分的派分提示词（审查要点、接口草案要求、固定点、重试与打回材料） |
| `lib/read-state.js` | 只读路径：把项目解析成当前状态，只需要 store；「待批准 / 需重验 / 旧结果作废 / 缺声明」也在这里由事实推导 |
| `lib/report-rules.js` | 回报与理由的规则：子对话的回报算不算数（含三段审查与「接口先讲清」）、打回要不要理由 |
| `lib/phases.js` | 阶段枚举（读写两侧共用的那几个字符串） |
| `lib/documents.js` | 状态文件的格式：project / acceptance / plan 与验收标准的渲染和解析、**检查声明**与**整体核对**的校验/读写、格式规则、契约与检查指纹（含声明原文） |
| `lib/plan-rules.js` | 计划的规则：编号、依赖成环、文件集重叠、覆盖与契约、部分的定义指纹 |
| `lib/criteria.js` | 验收标准的身份与四把指纹（内容/编号/检查/契约）+ 整体核对批准 ——一起更新；检查批准里记 `chg`（检查真的变过的时间） |
| `lib/text.js` | 文本与路径的几个纯函数（trim、归一、去空白列表、项目名合法性） |
| `lib/decision.js` | 「此刻等用户裁决什么」与收尾进度：判定只在这里；多个部分同时待确认时给出候选列表（每个候选带自己的编号与材料） |
| `lib/store.js` | markdown 落盘：读写与迁移前的备份，文件名与顺序都取自 commit 的文档清单 |
| `lib/commit.js` | 落盘接缝与文档清单：有哪几份、叫什么名、按什么顺序、拼错 key 就报错 |
| `lib/format.js` | 给人看的排版 |
| `lib/panel-data.js`、`lib/panel-routes.js`、`lib/project-reader.js` | 面板的视图模型、路由、按工作区读取 |
| `lib/skills.js` | 五个随包技能：三个流程技能（wayfinder → to-spec → to-tickets）与两个独立技能（架构扫描、两轴审查）；本地优先、包里兜底，一律只给用户 |
| `lib/records.js`、`lib/record-writer.js` | 部分记录（含 `### 审查` 三段、`[声明]` 快照与收尾的 `### 整体核对`）的编解码与串行写入 |
| `lib/checks.js`、`lib/exec.js` | 检查的执行与判定、声明快照（`snapshotOf`）与统一结果视图（`checkResultView` / `overallResultView`） |
| `lib/scheduler.js` | 并行派分的判断 |
| `lib/migrate.js`、`lib/fingerprint.js` | 旧格式迁移、契约文件指纹 |
| `lib/capabilities.js`、`lib/doctor.js`、`lib/config.js`、`lib/workspace.js`、`lib/git.js` | 能力探测、自检、配置、工作区调查、越界检查 |

其余都在 `lib/` 下按名字自解释；`node scripts/check.js` 会把宿主半的每个模块都加载一遍。

## 硬规矩

- **`/manager` 是唯一的武装入口。** 武装表在 `index.js` 建、按会话 id 记在进程内；工具闸门在 `lib/tool-defs.js` 的 `execute` 入口，命令入口在 `lib/command.js`。状态机不感知武装，面板路由也不经过它。
- **随包技能一律只给用户**（`modelInvocable: false`）。模型走 `manager_flow_skill` 取三份流程技能的正文，子对话的审查要点内联在派分提示词里 —— 别把技能正文再注册成模型可调，那会重新打开「没跑 /manager 也能动」的口子。
- **子对话报 `done` 必须带 `review` 三段**（架构 / 标准 / 规格，每条带文件位置），其中架构轴还要各有一条以「接口：」「接口变化：」开头的条目：校验在 `lib/report-rules.js`（两条前缀是 `INTERFACE_DRAFT_PREFIX` / `INTERFACE_CHANGE_PREFIX`），落盘在 `lib/records.js` 的 `### 审查`。审查只记录、不参与验收判定。
- **检查声明是检查定义的一部分。** 命令 / 产物检查带 `proves` + `notProves`，判断型只带 `lookFor`；整体核对（`project.md` 的 `## 核对`）用同一套两项声明。结构校验只在 `lib/documents.js` 的 `checkClaimProblem` / `checkVerify` —— 单行、非空、≤300 字、按类型必填/禁多余项；**不要**在别处另加语义判断、评分、关键词黑名单或默认文案（spec「Out of Scope」明确排除）。声明原文必须进 `checkFingerprint`（`canonicalCheck`），无声明旧检查的规范化形状保持 0.8.1 不变。
- **改检查或声明 = 待批准 + 旧结果失效。** 检查批准在 `lib/criteria.js` 的 `checkApprovalEntries`（`chg` 记「检查真的变过」的批准时间）；「需重验 / 待确认作废 / 收尾作废」由 `lib/read-state.js` 的 `changedSince` / `acceptanceStale` 推导，不是落盘字段；整体核对批准失效由 `verifyPending` 表达并复用 `awaiting-approval`。不要把 `chg` 丢掉或让重批整体核对顺带重置 AC 批准。
- **声明快照只从已批准的定义抄。** 验收 / 收尾写记录时用 `lib/checks.js` 的 `snapshotOf`，在 `lib/records.js` 落成 `[声明]` 行 / `### 整体核对` 段；不取自子对话回报或用户文本。所有展示面（状态文本、面板、确认卡、`manager_verify` 回话）走 `checkResultView` / `overallResultView`，不各自拼「证明了什么 / 没证明什么」。旧记录没有快照就标 `OLD_SNAPSHOT_TEXT`，不回填当前声明。
- **旧文件只宽容「一条声明都没写」的检查**（整体核对同理）：可读、标旧检查、别回写；一旦写了任一声明就必须完整合法。旧项目的验收 / 收尾 / 计划批准 / 单条批准由 `verifyClaimsGate` 等挡住，直到补写并批准。
- **裁决通知只是唤醒，不是裁决的一部分。** 两条路（`lib/command.js` 的命令路径、`lib/panel-routes.js` 的面板路径）都只把「用户做了什么」交给 `lib/host.js` 的 `notifyDecision`；投递失败静默退回「待通知」（由 `lib/tool-defs.js` 在下次工具结果开头带回），绝不能影响裁决本身。要加一种用户裁决，除了状态机，还得在 `lib/host.js` 的 `DECISION_STEPS` 里写下「做了什么 + 请接着做什么」。

## 测试的写法

状态机的用例全部用**假 store 与假子对话执行器**，不碰真实会话、不需要网络。0.9.0 的检查声明、整体核对重批、旧结果失效、证据快照与旧项目补齐主线在 `test/acceptance-checks.test.js`；纯格式 / 指纹在 `test/criteria.test.js`、`test/documents.test.js`、`test/criteria-approval.test.js`；快照与结果视图在 `test/checks.test.js`、`test/records.test.js`；展示在 `test/panel-data.test.js`、`test/client.test.js`；doctor 同名技能诊断在 `test/doctor.test.js`。
接线面的用例（命令、工具、武装、技能注册、地图引导、裁决通知）用假 `ctx` 与假技能目录，见 `test/registration.test.js` 与 `test/arming.test.js`。
少数几个真的开进程：`test/exec.test.js`（真命令）与 `test/stray.test.js`（真 git 仓库）。

新测试不要再自己搭世界：[test/world.js](test/world.js) 给了 `approved()`（已批准、可派分）、
`twoParts()`、`REPORTS`（三种回报）、`writeRecords()`（手写台账）、`failingStore()`、
`until()` 这些底稿。老测试按需迁移，不要求一次性重写。
默认世界里的检查带示例声明；要造 0.8.1 旧文件用 `test/world.js` 的 `stripClaimLines`（去掉验收标准里的声明）、`stripSnapshotLines`（去掉记录里的快照）、`stripStandardSection` / `asLegacyProject`（无 `## 标准`、无声明、无快照的旧项目），别手写第二套。

**改函数签名之前先 grep 调用点。** 这个项目栽过两次：加了参数却漏了某个调用点，
测试还是绿的 —— 因为那条路径没有用例走过。补用例要补**触发条件**，不是补代码。

## 一条约定

护栏落在**返回值**上，不要落在提示词里。「请在确认后再继续」这种话是拦不住的，
只有「这个操作必须 `by: 'user'`，而模型手上没有这个工具」才拦得住。
