/**
 * 单进程跑完全部测试。
 *
 * 一个 `node test/run.js` 就够了 —— 不再串十个进程，
 * 也不需要 `node --test`（它会为每个文件 spawn 一个子进程）。
 *
 * 文件在这里**自动收录**：漏加一行 import 就静默不跑，是这类测试最常见的一种失效，
 * 所以按目录扫、按名字排序。新增测试文件不必记得改这里。
 */

import { readdirSync } from 'node:fs'

const files = readdirSync(new URL('.', import.meta.url))
  .filter((name) => name.endsWith('.test.js'))
  .sort()

for (const name of files) {
  await import(new URL(name, import.meta.url).href)
}
