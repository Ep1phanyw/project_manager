/**
 * 自检：把「这个版本到底给了什么」摊开给人看。
 *
 * 跨版本最难受的坏法不是功能坏掉，而是**插件激活失败、整条启动链退出** ——
 * 那时用户只看到 DSH 起不来，不知道是哪个插件缺了哪个接口。
 * doctor 就是让这件事变成可诊断的。
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { TOOL_FLOW_SKILL } from './tool-defs.js'

/**
 * 读 DSH 的真实版本。
 *
 * 宿主进程里拿不到 `DSH_INSTALL_DIR`（那个只导出给 shell 子进程），所以要
 * 多试几条路：环境变量 → 安装目录 → Electron 的 resourcesPath → 可执行文件旁。
 * 返回 { version, source }，source 用来在报告里说清「这条是怎么读到的」。
 */
export function detectDshVersion(env = process.env, read = readFileSync, proc = process) {
  if (env?.DSH_VERSION) return { version: String(env.DSH_VERSION), source: '环境变量' }

  const files = []
  if (env?.DSH_INSTALL_DIR) {
    files.push(['DSH_INSTALL_DIR', join(env.DSH_INSTALL_DIR, 'package.json')])
  }
  if (proc?.resourcesPath) {
    files.push(['resourcesPath', join(proc.resourcesPath, 'app.asar', 'dsh', 'package.json')])
  }
  if (proc?.execPath) {
    files.push([
      'execPath',
      join(dirname(proc.execPath), 'resources', 'app.asar', 'dsh', 'package.json'),
    ])
  }

  for (const [source, file] of files) {
    try {
      const manifest = JSON.parse(read(file, 'utf8'))
      if (typeof manifest?.version === 'string' && manifest.version) {
        return { version: manifest.version, source }
      }
    } catch {
      // 换个地方再试
    }
  }

  return { version: '', source: '' }
}

/** 期望范围，从本插件自己的 package.json 里读。 */
export function detectExpectedRange(read = readFileSync) {
  try {
    const manifest = JSON.parse(read(new URL('../package.json', import.meta.url), 'utf8'))
    return manifest?.engines?.dsh ?? ''
  } catch {
    return ''
  }
}

/**
 * 版本是否落在声明范围里。
 *
 * 只认 engines 里会出现的那几种写法：`>=` `>` `<=` `<` `=`、裸版本（精确）、
 * `^` 与 `~`、以及 `||` 分隔的备选；空格分隔表示同时满足。判不了返回 null ——
 * 这个函数的结论只用于「提示」，ADR-0003 里能力是否可用不看版本号。
 */
export function versionInRange(version, range) {
  const target = parseVersion(version)
  if (target === null || typeof range !== 'string' || range.trim() === '') return null

  const alternatives = range
    .split('||')
    .map((part) => part.trim())
    .filter(Boolean)
  if (alternatives.length === 0) return null

  let understood = false
  for (const alternative of alternatives) {
    const result = matchAlternative(target, alternative)
    if (result === null) continue
    understood = true
    if (result) return true
  }
  return understood ? false : null
}

/** `v1.2` / `1.2.3-alpha.1` → 各段。认不出返回 null。 */
function parseVersion(text) {
  if (typeof text !== 'string') return null
  const matched = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(text.trim())
  if (!matched) return null
  return {
    parts: [Number(matched[1]), Number(matched[2] ?? 0), Number(matched[3] ?? 0)],
    prerelease: matched[4] ? matched[4].split('.') : [],
  }
}

/** semver 的先后：数字段、再比预发布（没有预发布的大于有预发布的）。 */
function compareVersion(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left.parts[index] !== right.parts[index]) {
      return left.parts[index] < right.parts[index] ? -1 : 1
    }
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0
  if (left.prerelease.length === 0) return 1
  if (right.prerelease.length === 0) return -1

  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index += 1) {
    const one = left.prerelease[index]
    const other = right.prerelease[index]
    if (one === undefined) return -1
    if (other === undefined) return 1
    const oneNumber = /^\d+$/.test(one)
    const otherNumber = /^\d+$/.test(other)
    if (oneNumber && otherNumber) {
      const a = Number(one)
      const b = Number(other)
      if (a !== b) return a < b ? -1 : 1
      continue
    }
    // 数字标识符小于字母标识符
    if (oneNumber) return -1
    if (otherNumber) return 1
    if (one !== other) return one < other ? -1 : 1
  }
  return 0
}

/** 把一条比较式拆成「上界 / 下界」，逐条判；认不出返回 null。 */
function matchAlternative(target, alternative) {
  const comparators = alternative.match(/(?:>=|<=|>|<|=|\^|~)?\s*v?\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?/g)
  if (!comparators || comparators.join(' ').replace(/\s+/g, ' ') !== alternative.replace(/\s+/g, ' ')) {
    return null
  }

  for (const raw of comparators) {
    const operator = /^(>=|<=|>|<|=|\^|~)/.exec(raw)?.[1] ?? ''
    const bound = parseVersion(raw.slice(operator.length).trim())
    if (bound === null) return null

    const compared = compareVersion(target, bound)
    if (operator === '>=' && compared < 0) return false
    if (operator === '>' && compared <= 0) return false
    if (operator === '<=' && compared > 0) return false
    if (operator === '<' && compared >= 0) return false
    if ((operator === '' || operator === '=') && compared !== 0) return false

    if (operator === '^' || operator === '~') {
      if (compared < 0) return false
      const upper = caretUpperBound(bound, operator)
      if (compareVersion(target, upper) >= 0) return false
    }
  }
  return true
}

/** `^` 与 `~` 的上界：^1.2.3 → 2.0.0，^0.2.3 → 0.3.0，~1.2.3 → 1.3.0。 */
function caretUpperBound(bound, operator) {
  const [major, minor] = bound.parts
  if (operator === '~') {
    return { parts: [major, minor + 1, 0], prerelease: [] }
  }
  if (major > 0) return { parts: [major + 1, 0, 0], prerelease: [] }
  if (minor > 0) return { parts: [0, minor + 1, 0], prerelease: [] }
  return { parts: [0, 0, bound.parts[2] + 1], prerelease: [] }
}

/** 实际验证过的 DSH 版本：清单外的版本按能力探测跑，不靠版本号。 */
export const VERIFIED_VERSIONS = ['0.2.3-alpha.2', '0.3.0-rc.1', '0.3.0-rc.5', '0.4.0-rc.2']

function line(ok) {
  return ok ? '在' : '缺'
}

/**
 * 同名条目的一句话标签：名字 + 注册表给出的来源证据（来源 / provider / 路径），
 * 给 doctor 与 `/manager` 的提示共用一套说法。缺什么就只写有什么，不补猜。
 */
export function describeSkillEntry(entry) {
  if (typeof entry === 'string') return entry
  if (!entry || typeof entry !== 'object') return ''
  const parts = []
  if (typeof entry.source === 'string' && entry.source) parts.push(`来源：${entry.source}`)
  if (typeof entry.provider === 'string' && entry.provider) parts.push(`provider=${entry.provider}`)
  if (typeof entry.path === 'string' && entry.path) parts.push(entry.path)
  const origin = parts.join('，')
  return origin ? `${entry.name}（${origin}）` : entry.name
}

/** 把收集到的事实排成给人看的报告。纯函数，好测。 */
export function formatDoctorReport(facts) {
  const { version, versionSource, expected, capabilities, config, git, workspace, projects, skills } =
    facts
  const missing = capabilities.filter((item) => !item.ok)
  const lines = ['manager 自检', '']

  const inRange = versionInRange(version, expected)
  lines.push(
    version
      ? `DSH 版本：${version}${versionSource ? `（来源：${versionSource}）` : ''}`
      : 'DSH 版本：读不到 —— 宿主进程里没有可用的版本来源（环境变量 / 安装目录 / app.asar 都没命中）',
    `期望范围：${expected || '（没写）'}`,
    version && expected
      ? `范围判断：${inRange === null ? '判不了' : inRange ? '在范围内' : '不在范围内'}` +
        (inRange === false ? ' —— 可能缺接口，往下看' : '')
      : '范围判断：信息不全',
    `已验证清单：${VERIFIED_VERSIONS.join('、')}${
      version
        ? VERIFIED_VERSIONS.includes(version)
          ? '　—— 当前版本在清单里'
          : '　—— 当前版本不在清单里：按能力探测运行'
        : ''
    }`,
    '',
    `工作区：${workspace}`,
    `状态目录：${join(workspace, '.scratch')}`,
    `已有项目：${projects.length > 0 ? projects.join('、') : '（没有）'}`,
    '',
    '能力：',
  )

  for (const item of capabilities) {
    lines.push(`  ${line(item.ok)}  ${item.name}${item.ok || !item.note ? '' : `　—— ${item.note}`}`)
  }

  lines.push('', '配置：', `  snapshot=${config.snapshot}　evidenceTypes=${config.evidenceTypes.join('/')}`)

  lines.push(
    '',
    `git：${git.ok ? `可用（${git.note}）` : `不可用（${git.note}）`}`,
    git.ok ? '  → 快照与越界改动检查可用' : '  → 快照与越界改动检查会跳过，不影响其他功能',
  )

  // 流程技能（进 /manager 引导）与独立技能（只给用户手动调）分开报：
  // 「有哪些、缺哪类」一眼看得出，不用去猜某个名字属于哪一边。
  const flowSkills = skills.flow ?? { original: skills.original ?? [], alias: skills.alias ?? [] }
  const standaloneSkills = skills.standalone ?? { original: [], alias: [] }
  const names = (list) => (list.length > 0 ? `（${list.join('、')}）` : '')

  lines.push(
    '',
    '技能：',
    `  流程技能：原名 ${flowSkills.original.length} 个${names(flowSkills.original)}`,
    `            别名 ${flowSkills.alias.length} 个${names(flowSkills.alias)}`,
    `  独立技能：原名 ${standaloneSkills.original.length} 个${names(standaloneSkills.original)}`,
    `            别名 ${standaloneSkills.alias.length} 个${names(standaloneSkills.alias)}`,
  )
  if (flowSkills.alias.length > 0) {
    lines.push('            流程技能的正文由模型经 manager_flow_skill 取；别名只影响用户手动调用')
  }

  // 同名优先级只看注册表实际让谁胜出：不让「modelInvocable:false」这种属性冒充「被盖住」。
  // 判断不了就如实说判断不了，宁可不说，也不给一个会被当成事实的错误结论。
  const shadowed = skills.shadowed ?? []
  const byPlugin = skills.byPlugin ?? []
  const unknown = skills.unknown ?? []
  if (shadowed.length > 0) {
    lines.push(
      `            同名技能原名被别的条目盖住：${shadowed.map(describeSkillEntry).join('、')} —— 模型调不到插件注册的原名，流程正文走 ${TOOL_FLOW_SKILL}`,
    )
  }
  if (byPlugin.length > 0) {
    lines.push(`            同名优先级：插件 runtime 注册的 ${byPlugin.join('、')} 胜出（没有被别的同名条目盖住）`)
  }
  if (unknown.length > 0) {
    lines.push(
      `            同名技能优先级判断不了：${unknown
        .map((item) => `${item.name}（${item.reason ?? '注册表没给出足够的来源信息'}）`)
        .join('、')} —— 不作「被盖住」的判断`,
    )
  }
  if (skills.unavailable) {
    lines.push(
      `            同名技能优先级判断不了：${skills.unavailable} —— 不作「被盖住」的判断`,
    )
  }

  // 软依赖由能力清单自己标（`hard: false`）。别靠名字前缀猜 —— 名字一改就静默失效。
  const noSubagents = capabilities.some((item) => item.hard === false && !item.ok)

  lines.push(
    '',
    noSubagents
      ? '结论：缺子对话能力 —— 本环境跑不了项目：能规划、能看状态，派分不行。'
      : missing.length === 0
        ? '结论：能力齐全，可以正常用。'
        : `结论：缺 ${missing.length} 项能力（${missing.map((item) => item.name).join('、')}）。缺的这些功能不可用，其余照常。`,
  )

  return lines.join('\n')
}
