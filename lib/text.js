/**
 * 文本与路径的几个纯函数：状态机、校验、编解码都要用，谁都不该自己再写一遍。
 */
export function trimmedText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function listOf(value) {
  if (!Array.isArray(value)) return []
  return value.map(trimmedText).filter(Boolean)
}

export function slugOf(name) {
  return name.replace(/\s+/g, '-')
}

export function reasonOf(error) {
  return error instanceof Error ? error.message : String(error)
}

export function normalizePath(path) {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
}
