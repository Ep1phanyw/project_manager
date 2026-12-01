/**
 * 落盘接缝：一次操作要写的文档，从「解析后的值」到「文件」，只经过这里。
 *
 * 为什么要它：写盘原来散在十处调用点上，每一处自己决定「这次写哪几份」、自己调渲染。
 * 拼错一个 key 不报错、直接静默少写一份 —— 项目看上去正常，其实半个状态没落盘。
 * 顺序（project.md 最后）也住在 store.js 深处，离每个调用点很远。
 *
 * 这里做四件事：**核对 key、渲染、按固定顺序排、交给 store**。
 * 渲染器由创建时注入（编解码住在 documents.js / records.js，不能反过来被 import）。
 */

/**
 * 文档清单：键、文件名、落盘顺序**只在这里定义一次**。
 *
 * 顺序即数组顺序，存在标记（project.md）必须最后写 —— 写到一半失败时，
 * 不会留下一个能被列出却读不全的项目。store 的读、写、备份都用这张表，
 * 加一份文档只改这里。
 */
export const DOCUMENTS = Object.freeze([
  { key: 'parts', file: 'parts.md' },
  { key: 'plan', file: 'plan.md' },
  { key: 'acceptanceRun', file: 'acceptance-run.md' },
  { key: 'acceptance', file: 'acceptance.md' },
  { key: 'project', file: 'project.md' },
])

/** 落盘顺序。 */
export const DOCUMENT_ORDER = Object.freeze(DOCUMENTS.map((doc) => doc.key))

/** 文档键 → 文件名。 */
export const FILE_OF = Object.freeze(
  Object.fromEntries(DOCUMENTS.map((doc) => [doc.key, doc.file])),
)

export function createCommit({ store, render = {} } = {}) {
  if (!store || typeof store.write !== 'function') {
    throw new Error('createCommit: 缺少 store')
  }

  /** 字符串视为「已经渲染好」（迁移与显式清空走这条），其余交给注入的渲染器。 */
  function textOf(key, value) {
    if (typeof value === 'string') return value
    const renderer = render[key]
    if (typeof renderer !== 'function') {
      throw new Error(`commit: 没有「${key}」的渲染器`)
    }
    return renderer(value)
  }

  /**
   * @param {string} slug 项目目录名
   * @param {Record<string, unknown>} documents 只放这次真的变了的文档
   * @returns {Record<string, string>} 实际写下去的内容（按落盘顺序）
   */
  function save(slug, documents) {
    if (!documents || typeof documents !== 'object') {
      throw new Error('commit: 没有要写的东西')
    }

    const keys = Object.keys(documents)
    if (keys.length === 0) throw new Error('commit: 没有要写的东西')

    for (const key of keys) {
      if (!DOCUMENT_ORDER.includes(key)) {
        throw new Error(`commit: 不认识的文档「${key}」（只认 ${DOCUMENT_ORDER.join(' / ')}）`)
      }
    }

    const ordered = {}
    for (const key of DOCUMENT_ORDER) {
      if (documents[key] !== undefined) ordered[key] = textOf(key, documents[key])
    }

    store.write(slug, ordered)
    return ordered
  }

  return { save }
}
