import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PROJECT_FILE = 'project.md'
const ACCEPTANCE_FILE = 'acceptance.md'
const PLAN_FILE = 'plan.md'
const PARTS_FILE = 'parts.md'
const ACCEPTANCE_RUN_FILE = 'acceptance-run.md'

/** 文档键 → 文件名。顺序不在这里定，见 lib/commit.js。 */
const FILE_OF = {
  parts: PARTS_FILE,
  plan: PLAN_FILE,
  acceptanceRun: ACCEPTANCE_RUN_FILE,
  acceptance: ACCEPTANCE_FILE,
  project: PROJECT_FILE,
}

/**
 * 文件版状态存储：一个项目一个目录，目录里是普通 markdown。
 *
 * 只负责「哪个项目、哪个文件、写什么字」，怎么解释内容归 ProjectState。
 * 写入时 project.md 永远最后落 —— 它是「项目存在」的标记，
 * 所以半途失败不会留下一个能被列出却读不完的项目。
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

      return {
        project,
        acceptance: readOrNull(join(root, slug, ACCEPTANCE_FILE)),
        plan: readOrNull(join(root, slug, PLAN_FILE)),
        parts: readOrNull(join(root, slug, PARTS_FILE)),
        acceptanceRun: readOrNull(join(root, slug, ACCEPTANCE_RUN_FILE)),
      }
    },

    /**
     * 迁移前的备份：原样把当前文档复制到项目目录下的 backup-vN/。
     * 备份失败要让调用方知道 —— 没有备份的迁移不许发生。
     */
    backup(slug, documents) {
      const projectDir = join(root, slug)
      let name = 'backup-v1'
      let index = 2
      while (existsSync(join(projectDir, name))) name = `backup-v1-${index++}`

      const dir = join(projectDir, name)
      mkdirSync(dir, { recursive: true })

      const files = [
        ['project', PROJECT_FILE],
        ['acceptance', ACCEPTANCE_FILE],
        ['plan', PLAN_FILE],
        ['parts', PARTS_FILE],
        ['acceptanceRun', ACCEPTANCE_RUN_FILE],
      ]
      for (const [key, file] of files) {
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
