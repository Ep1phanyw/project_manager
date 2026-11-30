/**
 * 语法与导入检查：把宿主半的每个源码模块真的加载一遍。
 *
 * 比 `node --check` 强一点 —— 语法错和写错的 import 都会在这里炸，
 * 而不必等到某条测试恰好覆盖到它。
 *
 * 浏览器半 `client.js` 不在这里加载：它需要 `window.__ModuleLoader__`，
 * 由 `test/client.test.js` 用假 window 加载。
 */

import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = new URL('../', import.meta.url)

/** lib/ 下所有 .js，含将来可能出现的子目录。 */
function collect(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir)
    if (entry.isDirectory()) out.push(...collect(url))
    else if (entry.name.endsWith('.js')) out.push(url)
  }
  return out
}

const files = [new URL('./index.js', root), ...collect(new URL('./lib/', root))].sort((a, b) =>
  a.href.localeCompare(b.href),
)

const failures = []

for (const file of files) {
  try {
    await import(file.href)
    console.log(`ok   ${fileURLToPath(file).replace(fileURLToPath(root), '')}`)
  } catch (error) {
    failures.push({ file: fileURLToPath(file), error })
    console.log(`FAIL ${fileURLToPath(file).replace(fileURLToPath(root), '')}`)
  }
}

if (failures.length > 0) {
  console.error(`\n${failures.length} 个模块加载失败：`)
  for (const { file, error } of failures) {
    console.error(`\n${file}\n  ${error instanceof Error ? error.message : String(error)}`)
  }
  process.exitCode = 1
} else {
  console.log(`\n${files.length} 个模块都能加载。`)
}
