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
| `index.js` | 宿主半入口：注册命令与工具、把会话接到状态机上（123 行，只剩接线） |
| `lib/command.js` | `/manager` 命令：十三个关键字的分派与回话 |
| `lib/tool-defs.js` | 七个工具的 schema、名字、输出契约与注册适配器（模型看到的契约） |
| `lib/host.js` | 平台适配器：子对话、git 快照、来源校验、读文件、写日志、面板路由、自检装配、引导与技能注册 |
| `client.js` | 浏览器半：项目面板（手写、零构建） |
| `lib/project-state.js` | 状态机与校验器（本项目的心脏） |
| `lib/read-state.js` | 只读路径：把项目解析成当前状态，只需要 store |
| `lib/report-rules.js` | 回报与理由的规则：子对话的回报算不算数、打回要不要理由 |
| `lib/phases.js` | 阶段枚举（读写两侧共用的那几个字符串） |
| `lib/documents.js` | 状态文件的格式：project / acceptance / plan 与验收标准的渲染和解析、格式规则、契约与检查指纹 |
| `lib/plan-rules.js` | 计划的规则：编号、依赖成环、文件集重叠、覆盖与契约、部分的定义指纹 |
| `lib/criteria.js` | 验收标准的身份与四把指纹（内容/编号/检查/契约）——一起更新 |
| `lib/text.js` | 文本与路径的几个纯函数（trim、归一、去空白列表、项目名合法性） |
| `lib/decision.js` | 「此刻等用户裁决什么」与收尾进度：判定只在这里 |
| `lib/store.js` | markdown 落盘：读写与迁移前的备份，文件名与顺序都取自 commit 的文档清单 |
| `lib/commit.js` | 落盘接缝与文档清单：有哪几份、叫什么名、按什么顺序、拼错 key 就报错 |
| `lib/format.js` | 给人看的排版 |
| `lib/panel-data.js`、`lib/panel-routes.js`、`lib/project-reader.js` | 面板的视图模型、路由、按工作区读取 |
| `lib/skills.js` | 三个随包分发的技能 |
| `lib/records.js`、`lib/record-writer.js` | 部分记录的编解码与串行写入 |
| `lib/checks.js`、`lib/exec.js` | 检查的执行与判定 |
| `lib/scheduler.js` | 并行派分的判断 |
| `lib/migrate.js`、`lib/fingerprint.js` | 旧格式迁移、契约文件指纹 |
| `lib/capabilities.js`、`lib/doctor.js`、`lib/config.js`、`lib/workspace.js`、`lib/git.js` | 能力探测、自检、配置、工作区调查、越界检查 |

其余都在 `lib/` 下按名字自解释；`node scripts/check.js` 会把宿主半的每个模块都加载一遍。

## 测试的写法

状态机的用例全部用**假 store 与假子对话执行器**，不碰真实会话、不需要网络。
少数几个真的开进程：`test/exec.test.js`（真命令）与 `test/stray.test.js`（真 git 仓库）。

新测试不要再自己搭世界：[test/world.js](test/world.js) 给了 `approved()`（已批准、可派分）、
`twoParts()`、`REPORTS`（三种回报）、`writeRecords()`（手写台账）、`failingStore()`、
`until()` 这些底稿。老测试按需迁移，不要求一次性重写。

**改函数签名之前先 grep 调用点。** 这个项目栽过两次：加了参数却漏了某个调用点，
测试还是绿的 —— 因为那条路径没有用例走过。补用例要补**触发条件**，不是补代码。

## 一条约定

护栏落在**返回值**上，不要落在提示词里。「请在确认后再继续」这种话是拦不住的，
只有「这个操作必须 `by: 'user'`，而模型手上没有这个工具」才拦得住。