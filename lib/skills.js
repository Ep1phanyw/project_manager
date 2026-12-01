/**
 * 随插件一起分发的五个技能，分两类：
 *
 * - **流程技能**（FLOW）：wayfinder → to-spec → to-tickets，`/manager` 的建项目流程。
 * - **独立技能**（STANDALONE）：improve-codebase-architecture、code-review，
 *   只给用户手动调用，不进流程、不进 `manager_flow_skill`。
 *
 * 改写自 Matt Pocock 的 skills 仓库（MIT）：去掉 disable-model-invocation、
 * issue tracker 那段换成这个仓库的约定、wayfinder 的正文按地图与决定工单重写。
 * 改了哪几处与版权声明见 THIRD-PARTY-NOTICES.md。放在包里而不是运行时去读
 * 用户目录，是为了「装上就有」，不赌用户装了别的技能。
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { trimmedText } from './text.js'

export const FLOW = [
  {
    name: 'wayfinder',
    alias: 'project-manager-wayfinder',
    step: 1,
    description:
      'project_manager 流程第一步：把还没想透的事画成一张地图（.scratch/<项目名>/map.md）与一串决定工单（decisions/NN-*.md），一次会话解一张，解到「够 to-spec 写出 spec」为止。',
  },
  {
    name: 'to-spec',
    alias: 'project-manager-spec',
    step: 2,
    description: 'project_manager 流程第二步：把访谈收敛成 spec，写到 .scratch/<项目名>/spec.md。',
  },
  {
    name: 'to-tickets',
    alias: 'project-manager-tickets',
    step: 3,
    description:
      'project_manager 流程第三步：把 spec 拆成带先后关系的部分，写成 .scratch/<项目名>/issues/NN-*.md（沿用原技能的目录约定）。',
  },
]

/**
 * 独立技能：只注册、不进 `/manager` 引导，也不在 `manager_flow_skill` 的可取名字里。
 *
 * 用户想手动做一次架构扫描或两轴审查时才叫它们；建项目不会被两次全库扫描拖慢。
 * 与流程技能一样只给用户（modelInvocable: false）：模型手里的版本是把要点内联进
 * 派分提示词的那一份，技能正文不进入模型的可发现面。
 */
export const STANDALONE = [
  {
    name: 'improve-codebase-architecture',
    alias: 'project-manager-architecture',
    description:
      '手动做一次架构扫描：找出可以加深的模块（深模块词汇：module / interface / depth / seam / adapter / leverage / locality），出 HTML 报告，再挑一个访谈。不在建项目流程里。',
  },
  {
    name: 'code-review',
    alias: 'project-manager-review',
    description:
      '手动做两轴审查：Standards（仓库约定）与 Spec（该做的事）各由一个并行子对话跑，并排报告、不合并排序。不在建项目流程里。',
  },
]

/** 包里自带的正文目录。 */
export function bundledRoot() {
  return fileURLToPath(new URL('../skills/', import.meta.url))
}

/** 用户自己装技能的目录，作为兜底。 */
export function userRoot() {
  return join(homedir(), '.agents', 'skills')
}

/**
 * 剥掉 frontmatter。
 *
 * 只在「第一行是 ---、其后每一行都像 key: value（或空行）、并且真的遇到收尾 ---」
 * 时才剥。否则正文以一条水平线开头时，会被误当成 frontmatter 整段吃掉。
 */
function stripFrontmatter(raw) {
  const lines = raw.split(/\r?\n/)
  if (lines[0]?.trim() !== '---') return raw

  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index].trim()
    if (line === '---') {
      const body = lines.slice(index + 1).join('\n')
      // 只有两条分隔线、后面没东西：当正文，别当成空技能。
      return body.trim() === '' ? raw : body
    }
    if (line !== '' && !/^[\w-]+\s*:/.test(line)) return raw
  }
  return raw
}

function readFrom(root, name) {
  if (root === null || root === undefined) return null

  const file = join(root, `${name}.md`)
  const fallback = join(root, name, 'SKILL.md')

  try {
    const path = existsSync(file) ? file : existsSync(fallback) ? fallback : null
    if (path === null) return null

    const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
    const body = stripFrontmatter(raw).trim()
    // 空文件（占位符、被清空）不算「装了」：否则包里那份正文永远用不上。
    return body === '' ? null : body
  } catch {
    // 读不动就当没有：一个技能文件的权限问题不该让整个插件起不来。
    return null
  }
}

/**
 * 读技能正文，并说出它从哪来：`local`（本机装了就叫这个名字）还是 `bundled`（包里那份）。
 *
 * 「本地优先、包里兜底」这件事只在这里写一次 —— 读正文和注册条目两条路都走它，
 * 免得一处改了另一处还按老顺序读。本机装了就跟着用户的版本走（他改过也生效）；
 * 没装才用插件自带的那份。
 */
export function readSkillWithSource(name, root = bundledRoot(), fallbackRoot = userRoot()) {
  const local = readFrom(fallbackRoot, name)
  if (local !== null) return { body: local, source: 'local' }

  const bundled = readFrom(root, name)
  return bundled === null ? null : { body: bundled, source: 'bundled' }
}

/** 读正文，只关心内容：`readSkillWithSource` 的那一半。 */
export function readSkill(name, root = bundledRoot(), fallbackRoot = userRoot()) {
  return readSkillWithSource(name, root, fallbackRoot)?.body ?? null
}

/**
 * 注册用的条目（只含流程技能；全部技能用 `skillRegistrations`）：每个技能注册两份。
 *
 * - **原名**：本机没装同名技能时，用户按原名手动调用。
 * - **前缀别名**：同名注册是 first-wins，本机装过同名技能时原名那份永远抢不到；
 *   别名不会撞车，所以任何机器上都能手动调用。
 *
 * 流程技能一律只给用户（modelInvocable: false）：模型不走技能通道拿正文，
 * 武装后经 manager_flow_skill 取 —— 技能正文不进入模型的可发现面。
 */
export function flowSkillRegistrations(root = bundledRoot(), fallbackRoot = userRoot()) {
  const registrations = []

  for (const skill of FLOW) {
    // 「本地优先、包里兜底」由 readSkillWithSource 一处定义，这里只管排版与注册。
    const found = readSkillWithSource(skill.name, root, fallbackRoot)
    if (!found) continue
    const { body, source } = found

    const content = [
      `这是 project_manager 建项目流程的第 ${skill.step} 步（原技能：${skill.name}）。`,
      '做完这一步就停下来等用户回话，不要连续跑后面的步骤。',
      '',
      body,
    ].join('\n')

    const invocation = { modelInvocable: false, userInvocable: true }

    registrations.push({
      name: skill.name,
      description: skill.description,
      content,
      invocation,
      source,
    })
    registrations.push({
      name: skill.alias,
      description: skill.description,
      content,
      invocation,
      source,
    })
  }

  return registrations
}

/**
 * 独立技能的注册条目：同样「原名 + 前缀别名」两份，同样只给用户。
 *
 * 与流程技能唯一的差别是正文不加流程包装 —— 它们是被整份手动调用的上游技能。
 */
export function standaloneSkillRegistrations(root = bundledRoot(), fallbackRoot = userRoot()) {
  const registrations = []

  for (const skill of STANDALONE) {
    const found = readSkillWithSource(skill.name, root, fallbackRoot)
    if (!found) continue
    const { body, source } = found
    const invocation = { modelInvocable: false, userInvocable: true }

    for (const name of [skill.name, skill.alias]) {
      registrations.push({ name, description: skill.description, content: body, invocation, source })
    }
  }

  return registrations
}

/** 随包的**全部**技能注册条目：流程技能在前、独立技能在后。 */
export function skillRegistrations(root = bundledRoot(), fallbackRoot = userRoot()) {
  return [
    ...flowSkillRegistrations(root, fallbackRoot),
    ...standaloneSkillRegistrations(root, fallbackRoot),
  ]
}

/** 本机（或包里）缺了哪几个技能。 */
export function missingSkills(root = bundledRoot(), fallbackRoot = userRoot()) {
  return FLOW.filter((skill) => readSkill(skill.name, root, fallbackRoot) === null).map(
    (skill) => skill.name,
  )
}

/** `/manager` 输出的短指令：只有步骤名，正文走技能通道（技能只给用户，模型用 manager_flow_skill 取）。 */
export function flowBrief(root = bundledRoot(), fallbackRoot = userRoot()) {
  const lines = [
    '这个工作区还没有项目。按下面的顺序把项目立起来，每步做完都停下来等用户回话，不要一口气跑完。',
    '',
    ...FLOW.map(
      (skill) =>
        `${skill.step}. 用 manager_flow_skill 取 ${skill.name} 的正文（别名 ${skill.alias}）—— ${skill.description}`,
    ),
    '',
    '每轮访谈都用提问框（ask_user_question）成批问：一轮 3–6 题、推荐项排第一并标「推荐」、允许自定义答案；这个环境没有选择框，就把问题列成编号清单等用户逐条回。',
    '',
    '流程技能只给用户手动调用；你（模型）一律通过 manager_flow_skill 取正文。',
    '为什么带前缀：本机若装过同名技能，原名那份会被本机版本盖住；project-manager-* 不会撞车，用户手动调用总能叫到。',
    '',
    '拆完之后，先用 manager_start 立项：目标和每条验收标准也照上面的提问框问清楚 —— 先问「哪些算做完」，再逐条问「怎么核对」。',
    '然后用 manager_plan 提交计划：每个部分填上文件集与证据类型，',
    '并把 - 来源：<文件名> 写上（插件会核对那个文件真的存在）。计划提交后停下，等用户 /manager approve。',
  ]

  const missing = missingSkills(root, fallbackRoot)
  if (missing.length > 0) {
    lines.push(
      '',
      `注意：缺少 ${missing.join('、')} 的正文（包内和 ~/.agents/skills/ 都没找到）。`,
      '缺的那几步跳过并如实告诉用户；如果三个都缺，直接问目标和验收标准，用 manager_start 起项目。',
    )
  }

  return lines.join('\n')
}

/**
 * 回到会话时的地图引导：一张地图「接着解」，多张地图列出来让用户挑。
 *
 * 文字只写一份放这里；探测（读 `.scratch/<名字>/map.md`、取最后改动时间）在
 * `lib/host.js` 的 `listMaps` 里。插件不读 `decisions/`、不算前沿 —— 还剩几张、
 * 下一张解哪个，由 wayfinder 正文按工单的 `Status:` 自己判断，交棒也由它判。
 */

/** 多张地图共用同一个排序：最后改动时间倒序，同一时间按名字，读起来才稳定。 */
export function byLastModified(a, b) {
  const byTime = trimmedText(b?.modifiedAt).localeCompare(trimmedText(a?.modifiedAt))
  return byTime === 0 ? trimmedText(a?.name).localeCompare(trimmedText(b?.name)) : byTime
}

/**
 * 一张地图时的短引导：接着解，不从头访谈。
 *
 * 与 `flowBrief()` 互斥：打得出来这段，就不要打三步流程，也不要打「先读懂现状」——
 * 那是「还没有地图、要重新开始访谈」时才需要的。
 */
export function continueBrief(map) {
  const name = trimmedText(map?.name) || '<项目名>'
  const path = trimmedText(map?.path) || `.scratch/${name}/map.md`

  return [
    `这个工作区已经有地图：${path}（决定工单在 .scratch/${name}/decisions/）。`,
    '第一步还没做完：用 wayfinder 的 Work through the map 模式接着解前沿工单 —— 正文用 manager_flow_skill 取（wayfinder / project-manager-wayfinder），不要从头访谈一遍。',
    '解到「路已经清楚」就停下，交给 to-spec → to-tickets；插件不读决定工单、不报进度，交棒由 wayfinder 判断。',
  ].join('\n')
}

/** 多张地图：按最后改动时间倒序列出来让用户用 `/manager <项目名>` 指定，插件不替他挑。 */
export function mapPicker(maps) {
  const rows = (Array.isArray(maps) ? maps : [])
    .filter((map) => trimmedText(map?.name) !== '')
    .sort(byLastModified)

  return [
    `这个工作区有 ${rows.length} 张还没立项的地图。插件不替你挑，用 /manager <项目名> 指定要接着解哪一张：`,
    '',
    ...rows.map((map, index) => {
      const name = trimmedText(map.name)
      const path = trimmedText(map.path) || `.scratch/${name}/map.md`
      const at = trimmedText(map.modifiedAt) || '读不到'
      return `${index + 1}. ${name} —— ${path}（最后改动 ${at}）`
    }),
    '',
    '选定之后同样用 wayfinder 的 Work through the map 模式接着解；解完再走 to-spec → to-tickets。',
  ].join('\n')
}
