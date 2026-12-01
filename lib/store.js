import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { DOCUMENTS, FILE_OF } from './commit.js'

const PROJECT_FILE = FILE_OF.project

/**
 * 文件版状态存储：一个项目一个目录，目录里是普通 markdown。
 *
 * 只负责「哪个项目、哪个文件、写什么字」，怎么解释内容归 ProjectState。
 * 文档键与文件名、以及写入顺序都来自 `lib/commit.js` 的 DOCUMENTS —— 这里不再自带一份。
 */
export function createFsStore(root) {
  return {
    listProjects() {
      if (!existsSync(root)) return []

      return readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .filter((slug) => existsSync(join(root, slug, PROJECT_FILE)))
        .sort()
    },

    read(slug) {
      const project = readOrNull(join(root, slug, PROJECT_FILE))
      if (project === null) return null

      const documents = { project }
      for (const { key, file } of DOCUMENTS) {
        if (key === 'project') continue
        documents[key] = readOrNull(join(root, slug, file))
      }
      return documents
    },

    /**
     * 迁移前的备份：原样把当前文档复制到项目目录下的 backup-vN/。
     * 备份失败要让调用方知道 —— 没有备份的迁移不许发生。
     *
     * 它不经过 commit：这里没有要渲染的东西（拿到的就是文件原文），目标也是另一个目录。
     * 但「认不认识的文档键」这条照样查，不能悄悄少备份一份。
     */
    backup(slug, documents) {
      const projectDir = join(root, slug)
      let name = 'backup-v1'
      let index = 2
      while (existsSync(join(projectDir, name))) name = `backup-v1-${index++}`

      for (const key of Object.keys(documents ?? {})) {
        if (!Object.hasOwn(FILE_OF, key)) {
          throw new Error(`store.backup: 不认识的文档「${key}」`)
        }
      }

      const dir = join(projectDir, name)
      mkdirSync(dir, { recursive: true })

      for (const { key, file } of DOCUMENTS) {
        if (documents?.[key] === undefined || documents?.[key] === null) continue
        writeFileSync(join(dir, file), documents[key], 'utf8')
      }

      return name
    },

    write(slug, documents) {
      const dir = join(root, slug)
      mkdirSync(dir, { recursive: true })

      // 按调用方给的顺序写。顺序的不变量（project.md 最后）只在 lib/commit.js 里定义；
      // 这里只负责「键 → 文件名」的翻译，不再自带一套顺序。
      for (const key of Object.keys(documents ?? {})) {
        const file = FILE_OF[key]
        if (!file || documents[key] === undefined || documents[key] === null) continue
        writeFileSync(join(dir, file), documents[key], 'utf8')
      }
    },
  }
}

function readOrNull(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}
