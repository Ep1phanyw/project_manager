# 验收标准的身份与四把指纹必须一起写

## 背景

「用户收下了这份验收标准」在数据上其实是四件事同时发生：

1. `acceptanceHash` —— 这份**内容**（编号 + 文字）的指纹；
2. `acceptanceIds` —— 编号登记：用过的号只退役、不复用；
3. `checkApprovals` —— 每条标准「怎么验」的指纹，可以单独重新批准；
4. `contract` —— 验收依据文件的内容指纹，动了就作废。

它们散在五个动作里：启动项目、批准计划、重开标准、单独批准检查、重钉契约。
每处各自更新自己关心的那几位。**漏一个的表现是静默的**：某条路径把旧指纹当成新的，
之后验收照常「通过」，但它保护的已经不是原来那份东西了。这一轮的审计把它评为
「同一份判定有 5 个实现」之外的第二个高风险点。

## 决定

四把指纹的更新收进 `lib/criteria.js`，以**纯函数**的形式、进 project 出 patch：

- `approvalPatch({ project, acceptance, at, fileHash })`：批准路径一次给出四把指纹；
  编号登记冲突、契约文件读不到，都在这里变成一句问题返回。
- `criteriaPatch({ project, acceptance })`：重开标准只重算内容指纹与编号登记 ——
  检查的指纹要等下一次批准才算数，这是有意的。
- `refreshCheckApprovals({ project, ids, at })`：只换被点名的那几条，其余保留原批准时间。
- `brokenContractPaths(project, fileHash)`：契约被动过的路径。
- `registrationPatch(acceptance)`：启动时的编号登记。

状态机只负责两件它才懂的事：**「是不是用户」**（`userOnly`）与**落盘**（`commit.save`）。

## 考虑过的选项

- **留在原地，加一份「四个字段要一起改」的注释**：这正是失效发生的方式 —— 注释不会拦人，
  而且新加的动作（比如以后要支持「批量重开」）不会知道有这条约定。否决。
- **让 `commit` 校验「验收标准相关的字段必须成组出现」**：`commit` 只认识文档、不认识语义；
  把业务不变量塞进去，它就从「落盘接缝」变成第二台状态机。否决。
- **只抽 `approvalPatch`，其余留在状态机**：等于把最重要的不变量抽走、把「重开/单独批准」
  这几条次要但同源的路径留在原地，下一次改动照样会分叉。否决。

## 后果

- 任何动验收标准的动作都必须经过 `criteria.js`；它没有 store、没有「是不是用户」的概念，
  所以能直接喂数据测（`test/criteria.test.js`，7 条）。
- 批准路径的失败方式变干净了：编号冲突、契约文件读不到，都在写盘**之前**返回问题，
  不会先写一半再报错。
- `reopenCriteria` 只写两把指纹这一点现在有测试钉住 —— 它是「检查指纹要等重新批准」的表达，
  不是遗漏。
- 状态机瘦了约 100 行；`lib/project-state.js` 从 1700 行级降到 1609 行。

## 相关的决定

- 写盘只有一个接缝：[ADR-0007](./0007-one-write-seam-read-needs-store.md)。
- 裁决由状态机判定、展示只适配：[ADR-0005](./0005-decision-owned-by-state-machine.md)。
- 检查声明进入检查指纹、随批准失效并随证据固定：[ADR-0010](./0010-check-claims-approved-with-the-check-and-fixed-in-evidence.md)。它在检查指纹里加上 `proves` / `notProves` / `lookFor`，并补了整体核对自己的一把批准指纹。
