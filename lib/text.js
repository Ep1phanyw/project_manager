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

const BAD_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/**
 * 项目名的合法性 —— 它会变成一个目录名。
 *
 * 读写两侧都要用（读要先认得出名字，写要拒绝坏名字），所以住在纯函数这一层，
 * 不再由某一侧「顺便导出」。
 */
export function checkName(name) {
  if (!name) return '项目名不能为空'
  if (/[\r\n]/.test(name)) return '项目名不能包含换行'
  if (BAD_NAME_CHARS.test(name)) {
    return `项目名不能包含 \\ / : * ? " < > | 这些字符：「${name}」`
  }
  if (name === '.' || name === '..') return `项目名不能是「${name}」`
  if (RESERVED_NAME.test(name)) return `「${name}」是系统保留名，不能当目录名`
  return ''
}

export function normalizePath(path) {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
}
