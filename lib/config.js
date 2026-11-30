/**
 * 插件配置。
 *
 * 通用插件的底线：危险行为要能关、能收窄。这里只放需要用户决定的开关，
 * 其余保持零配置可用。
 */

import { EVIDENCE_TYPES } from './plan-rules.js'

export const SNAPSHOT_MODES = ['off', 'files', 'all']

/** 默认只提交这个部分声明的文件，不碰工作区里别的东西。 */
export const DEFAULT_SNAPSHOT_MODE = 'files'

// 证据类型的权威定义在 plan-rules.js：配置、解析、校验读的是同一份。
export const DEFAULT_EVIDENCE_TYPES = EVIDENCE_TYPES

/**
 * 快照模式。
 *
 * - `off`   不提交
 * - `files` 只 `git add` 这个部分声明的文件（默认）
 * - `all`   `git add -A`，提交整个工作区
 *
 * 配置优先，其次环境变量 `DSH_MANAGER_SNAPSHOT`，都非法就退回默认值 ——
 * 写错配置不该让插件起不来。
 */
/** 配置里留空（''）当没写：否则一个空字符串会把环境变量挡住。 */
function pick(configured, fromEnv) {
  const text =
    configured === undefined || configured === null ? '' : String(configured).trim()
  return text === '' ? fromEnv : configured
}

export function readSnapshotMode(config, env = process.env) {
  const raw = pick(config?.snapshot, env?.DSH_MANAGER_SNAPSHOT)
  const value = String(raw ?? '').trim().toLowerCase()
  return SNAPSHOT_MODES.includes(value) ? value : DEFAULT_SNAPSHOT_MODE
}

export const DEFAULT_PARALLEL_LIMIT = 3
export const HARD_PARALLEL_LIMIT = 8

/** 这些写法都算「关」：布尔 false 也算，别让 `preRun: false` 静默变成开。 */
const OFF_VALUES = new Set(['off', 'false', '0', 'no'])

/**
 * 批准时要不要把检查先跑一遍（预跑启发式）：默认开，
 * 配置 `preRun: 'off'`、`preRun: false` 或环境变量 `DSH_MANAGER_PRERUN=off` 可关。
 */
export function readPreRun(config, env = process.env) {
  const raw = pick(config?.preRun, env?.DSH_MANAGER_PRERUN)
  if (raw === false) return false
  return !OFF_VALUES.has(String(raw ?? '').trim().toLowerCase())
}

/**
 * 一次最多派几个部分：配置优先，其次环境变量 `DSH_MANAGER_PARALLEL`。
 * 默认 3，平台硬顶 8；写错就退回默认，不让一个环境变量把插件弄挂。
 */
export function readParallelLimit(config, env = process.env) {
  const raw = pick(config?.parallel, env?.DSH_MANAGER_PARALLEL)
  const text = String(raw ?? '').trim()
  // 只认完整的十进制整数：'3abc'、'2.9' 都是写错，不是 3 和 2。
  if (!/^\d+$/.test(text)) return DEFAULT_PARALLEL_LIMIT
  const value = Number(text)
  if (value < 1) return DEFAULT_PARALLEL_LIMIT
  return Math.min(value, HARD_PARALLEL_LIMIT)
}

/** 证据类型：默认四种，配置里可以加。 */
export function readEvidenceTypes(config) {
  const extra = Array.isArray(config?.evidenceTypes) ? config.evidenceTypes : []
  const cleaned = extra
    .map((item) => String(item ?? '').trim())
    .filter((item) => item.length > 0 && /^[a-zA-Z][\w-]*$/.test(item))

  return [...new Set([...DEFAULT_EVIDENCE_TYPES, ...cleaned])]
}
