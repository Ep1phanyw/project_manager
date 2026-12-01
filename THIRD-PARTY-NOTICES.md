# 第三方声明

本插件随包分发以下三个技能，都是**改写版**（改了什么见下）：

| 包内文件 | 上游技能 |
| --- | --- |
| `skills/grill-with-docs.md` | `grill-with-docs` |
| `skills/to-spec.md` | `to-spec` |
| `skills/to-tickets.md` | `to-tickets` |

来源：<https://github.com/mattpocock/skills>
许可：MIT，见下方原文。

**改动清单**（三份共同的在前，单独的在后；没列到的部分保持上游原样）：

1. 三份都去掉了 frontmatter 里的 `disable-model-invocation: true` —— 本插件要求这三份能被模型自己调用。
2. 三份都把「issue tracker 由 `/setup-matt-pocock-skills` 配置」那一段，换成这个仓库自己的约定（`.scratch/<feature>/` 下的 `spec.md` 与 `issues/NN-*.md`）。
3. `grill-with-docs` 的正文改写过：把「把 Skill 工具调两次」扩成具体说明，并补上「技能没装时内联做同样的事」的兜底。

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
