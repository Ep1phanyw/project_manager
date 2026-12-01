# 第三方声明

本插件随包分发以下三个技能，都是**改写版**（改了什么见下）：

| 包内文件 | 上游技能 |
| --- | --- |
| `skills/wayfinder.md` | `wayfinder` |
| `skills/to-spec.md` | `to-spec` |
| `skills/to-tickets.md` | `to-tickets` |

来源：<https://github.com/mattpocock/skills>
许可：MIT，见下方原文。

**改动清单**（三份共同的在前，单独的在后；没列到的部分保持上游原样）：

1. 三份都去掉了 frontmatter 里的 `disable-model-invocation: true`；注册形态由插件决定 —— 0.5.0 起流程技能只给用户手动调用，模型经 `manager_flow_skill` 取正文。
2. 三份都把「issue tracker 由 `/setup-matt-pocock-skills` 配置」那一段，换成这个仓库自己的约定（`.scratch/<feature>/` 下的 `spec.md`、`issues/NN-*.md`，以及 wayfinder 的 `map.md` + `decisions/NN-*.md`）。
3. `wayfinder` 的正文按本仓库的地图约定改写：地图固定 `.scratch/<effort>/map.md`、决定工单固定 `.scratch/<effort>/decisions/NN-<slug>.md`（靠 `Type:` / `Status: open|claimed|resolved` / `Blocked by:` 三行记类型、状态与依赖）；保留上游的六段骨架；终点写死为「决定攒够、够 to-spec 写出 spec」；研究工单不再起 `research/<name>` 分支、不推 PR，结论只写进工单的 `## Answer`；grilling / domain-modeling / research / prototype 的调用都补上「技能没装就内联做同样的事」的兜底。

MIT 允许复制、修改、再分发，条件是附上这段版权与许可声明 —— 本文件就是为此而存在。
上面三个文件来自上游，不是本插件作者的作品；改动已在上面的清单里列明。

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
