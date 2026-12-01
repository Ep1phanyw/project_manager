# 第三方声明

本插件随包分发以下五个技能，都是**改写版**（改了什么见下）：三个**流程技能**（进 `/manager` 的建项目流程）与两个**独立技能**（只给用户手动调用，不进流程）。

| 包内文件 | 上游技能 | 类别 |
| --- | --- | --- |
| `skills/wayfinder.md` | `wayfinder` | 流程技能 |
| `skills/to-spec.md` | `to-spec` | 流程技能 |
| `skills/to-tickets.md` | `to-tickets` | 流程技能 |
| `skills/improve-codebase-architecture.md` | `improve-codebase-architecture` | 独立技能 |
| `skills/code-review.md` | `code-review` | 独立技能 |

来源：<https://github.com/mattpocock/skills>
许可：MIT，见下方原文。

**改动清单**（共同的在前，按文件列的在后；没列到的部分保持上游原样）：

1. 五份都去掉了 frontmatter 里的 `disable-model-invocation: true`；注册形态由插件决定 —— 0.5.0 起随包技能一律只给用户手动调用（模型不可直接调用），流程技能的正文由模型经 `manager_flow_skill` 取。
2. 三个流程技能都把「issue tracker 由 `/setup-matt-pocock-skills` 配置」那一段，换成这个仓库自己的约定（`.scratch/<feature>/` 下的 `spec.md`、`issues/NN-*.md`，以及 wayfinder 的 `map.md` + `decisions/NN-*.md`）。
3. 三个流程技能的正文各加了一节 `## Asking the user`（提问协议）：一轮 = 一次 `ask_user_question` 调用带 3–6 题，每题 2–4 个选项 + 自定义，推荐项排第一并标「推荐」；开放题先给候选方向；验收标准先问「哪些算做完」、再逐条问「怎么核对」；没有提问工具的环境改列编号问题清单、不报阻塞、不静默跳过。
4. `wayfinder` 的正文按本仓库的地图约定改写：地图固定 `.scratch/<effort>/map.md`、决定工单固定 `.scratch/<effort>/decisions/NN-<slug>.md`（靠 `Type:` / `Status: open|claimed|resolved` / `Blocked by:` 三行记类型、状态与依赖）；保留上游的六段骨架；终点写死为「决定攒够、够 to-spec 写出 spec」；研究工单不再起 `research/<name>` 分支、不推 PR，结论只写进工单的 `## Answer`；grilling / domain-modeling / research / prototype 的调用都补上「技能没装就内联做同样的事」的兜底。
5. `improve-codebase-architecture`：去 frontmatter；保留「扫描 → HTML 报告 → 用户挑一个 → 访谈」的完整流程（临时目录、Tailwind/Mermaid CDN、before/after 图、Top recommendation）；把上游附件 `HTML-REPORT.md` 的脚手架、候选卡片字段、画图模式与风格要点**精简内联进正文**，删掉附件引用（技能正文是纯文本，相对链接会断）；`codebase-design` 的深度模块词汇（module / interface / implementation / depth / seam / adapter / leverage / locality + deletion test）内联一小段，并注明「装了 codebase-design 就以它为准」；对 `grilling` / `domain-modeling` 的调用补上缺装时就地内联的兜底。英文正文、中文注册描述。
6. `code-review`：去 frontmatter；保留全文与「两个并行子代理分别跑 Standards / Spec 两轴」的做法，以及 Fowler 坏味道清单；tracker 段换成本仓库约定（spec / issue 是 `.scratch/<feature>/` 下的 markdown，规矩见 `AGENTS.md` 与 `docs/agents/issue-tracker.md`），去掉 `/setup-matt-pocock-skills`；正文没有对其它技能的调用，因此没有兜底段可补。英文正文、中文注册描述。

MIT 允许复制、修改、再分发，条件是附上这段版权与许可声明 —— 本文件就是为此而存在。
上面五个文件来自上游，不是本插件作者的作品；改动已在上面的清单里列明。

上游作者在仓库 README 中明确邀请改编：
*"These skills are designed to be small, easy to adapt, and composable…
Hack around with them. Make them your own."*

---

## MIT License

Copyright (c) 2026 Matt Pocock

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
