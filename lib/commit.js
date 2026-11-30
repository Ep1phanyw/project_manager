/**
 * 落盘接缝：一次操作要写哪几份文档、按什么顺序落盘，只经过这里。
 *
 * 为什么要它：写盘原来散在十处调用点上，每一处自己决定「这次写哪几份」。
 * 拼错一个 key 不报错、直接静默少写一份 —— 项目看上去正常，其实半个状态没落盘。
 * 顺序（project.md 最后）也住在 store.js 里，离每个调用点都很远。
 *
 * 这里只做三件事：**核对 key、按固定顺序排、交给 store**。
 * 渲染（解析后的值 → 文本）仍留在调用点，是下一步的事（C3b）：那一步要动
 * 编码器，风险与这一刀不同级。
 */

/** 落盘顺序：存在标记（project.md）必须最后写。 */
export const DOCUMENT_ORDER = ['parts', 'plan', 'acceptanceRun', 'acceptance', 'project']

export function createCommit({ store }) {
  if (!store || typeof store.write !== 'function') {
    throw new Error('createCommit: 缺少 store')
  }

  /**
   * @param {string} slug 项目目录名
   * @param {Record<string, string>} documents 只放这次真的变了的文档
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
      if (documents[key] !== undefined) ordered[key] = documents[key]
    }

    store.write(slug, ordered)
    return ordered
  }

  return { save }
}
