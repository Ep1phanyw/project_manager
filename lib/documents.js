/**
 * 状态文件的格式：project.md / acceptance.md / plan.md 与验收标准的渲染和解析，
 * 以及「一条检查算不算写清楚了」这层格式规则。部分记录与收尾记录由 records.js 管。
 *
 * 落盘顺序、写哪几份由 lib/commit.js 管；这个文件只管每一份长什么样。
 */

import { createHash } from 'node:crypto'

import { EVIDENCE_TYPES, validatePlan } from './plan-rules.js'
import { renderRecords } from './records.js'
import { listOf, normalizePath, trimmedText } from './text.js'
export const HEADING_LINE = /^\s*#{1,6}\s/
const ACCEPTANCE_HEADING = /^## \[(AC-\d+)\][ \t]*(.*)$/
const ACCEPTANCE_FIELD = /^- (检查|期望退出码|输出匹配|允许空输出|内容匹配)[：:][ \t]*(.*)$/
const AC_ID = /^AC-\d+$/
const ACCEPTANCE_ID_LINE = /^- (AC-\d+) (在|退役)$/
const LEGACY_ACCEPTANCE_LINE = /^- \[AC-(\d+)\] (.*)$/
const PART_HEADING = /^## \[(P\d+)\] (.+)$/
const PLAN_FIELD = /^- (依赖|证据|覆盖|文件|来源)[：:](.*)$/
const APPROVAL_LINE = /^- (\S+) (批准|驳回|更新|验收标准改过|契约指纹更新|迁移：覆盖已自动分配|放弃)(?:[：:](.*))?$/
export const FORMAT_VERSION = 2

export function checkAcceptance(items) {
  if (items.length === 0) return '至少要有一条验收标准'

  const ids = new Set()
  for (const item of items) {
    const label = item.id ? `${item.id}「${item.text.slice(0, 12)}」` : `「${item.text.slice(0, 12)}」`

    if (!AC_ID.test(item.id)) return `验收标准编号「${item.id}」不合法，应形如 AC-1`
    if (ids.has(item.id)) return `验收标准编号重复：${item.id}`
    ids.add(item.id)

    if (!item.text) return `验收标准 ${label} 缺少正文`
    if (/[\r\n]/.test(item.text)) return `验收标准不能包含换行：${label}`

    const problem = checkCriterionCheck(item, label)
    if (problem) return problem
  }

  return ''
}

/**
 * 每条标准都要能回答「怎么核对」。回答不了，要么写检查，要么明确标成判断型 ——
 * 缺了这两者，验收就只能靠模型自己说。
 */
function checkCriterionCheck(item, label) {
  const check = item.check ?? {}

  if (!check.kind) {
    return `验收标准 ${label} 没有检查：给它一条命令、一条产物断言，或者标成判断型`
  }

  if (check.kind === 'judgement') return ''

  if (check.kind === 'command') {
    if (!check.command) return `验收标准 ${label} 的检查命令是空的`
    if (/[\r\n]/.test(check.command)) return `验收标准 ${label} 的检查命令不能包含换行`
    if (check.command.length > 300) {
      return `验收标准 ${label} 的检查命令太长了，写进脚本里再调用它`
    }
    if (!Number.isInteger(check.expectExit) || check.expectExit < 0) {
      return `验收标准 ${label} 的期望退出码必须是 0 或正整数`
    }
    // 「退出码 0 就算过」是最弱的检查：要么给一条输出断言，要么明说允许空输出。
    if (!check.output && check.allowEmptyOutput !== true) {
      return `验收标准 ${label} 的命令没有任何输出断言：要么给一条「输出匹配」，要么声明「允许空输出：是」`
    }
    return regexProblem(check.output, `验收标准 ${label} 的输出匹配`)
  }

  if (check.kind === 'artifact') {
    if (!check.path) return `验收标准 ${label} 的产物路径是空的`
    if (/[\r\n]/.test(check.path)) return `验收标准 ${label} 的产物路径不能包含换行`
    return regexProblem(check.match, `验收标准 ${label} 的内容匹配`)
  }

  return `验收标准 ${label} 的检查类型「${check.kind}」不认识；只接受 command / artifact / judgement`
}

function regexProblem(pattern, what) {
  if (!pattern) return ''
  try {
    new RegExp(pattern)
  } catch {
    return `${what}不是合法的正则：「${pattern}」`
  }
  return ''
}

/** 省略退出码就是 0；写了个不是整数的东西不是「是 0」，是写错了。 */
function normalizeExitCode(value) {
  if (value === undefined || value === null) return 0
  return Number.isInteger(value) ? value : NaN
}

export function normalizeAcceptance(value) {
  if (!Array.isArray(value)) return []
  return value.map((item, index) => ({
    id: trimmedText(item?.id) || `AC-${index + 1}`,
    text: trimmedText(item?.text),
    check: normalizeCheck(item?.check),
  }))
}

function normalizeCheck(check) {
  const kind = trimmedText(check?.kind)

  if (kind === 'command') {
    return {
      kind,
      command: trimmedText(check?.command),
      expectExit: normalizeExitCode(check?.expectExit),
      output: trimmedText(check?.output),
      allowEmptyOutput: check?.allowEmptyOutput === true,
    }
  }

  if (kind === 'artifact') {
    return { kind, path: trimmedText(check?.path), match: trimmedText(check?.match) }
  }

  if (kind === 'judgement') return { kind }

  return { kind }
}

export function checkVerify(verify) {
  if (!verify) return ''
  if (/[\r\n]/.test(verify)) return '核对命令不能包含换行'
  if (verify.length > 300) return '核对命令太长了，写进脚本里再调用它'
  return ''
}

export function normalizeContract(value) {
  const paths = listOf(value).map(normalizePath).filter(Boolean)
  // 目录也能当契约：它下面所有文件都算验收依据。
  return [...new Set(paths)]
}

export function checkContract(paths) {
  for (const path of paths) {
    if (/[\r\n]/.test(path)) return '契约文件路径不能包含换行'
    if (path === '无') return '契约文件路径不能写成「无」'
  }
  return ''
}

export function renderProject({
  name,
  goal,
  phase,
  approvals,
  acceptanceHash,
  verify,
  acceptanceIds = [],
  contract = [],
  checkApprovals = [],
}) {
  const lines = ['# ' + name, '', `阶段：${phase}`, `格式：${FORMAT_VERSION}`]
  if (acceptanceHash) lines.push(`验收指纹：${acceptanceHash}`)
  lines.push('', '## 目标', '', goal)

  if (verify) lines.push('', '## 核对', '', `命令：${verify}`)

  lines.push(...renderAcceptanceIds(acceptanceIds))
  lines.push(...renderContract(contract))
  lines.push(...renderCheckApprovals(checkApprovals))

  if (approvals.length > 0) {
    lines.push('', '## 审批', '')
    for (const record of approvals) {
      lines.push(`- ${record.at} ${LABEL_OF[record.kind]}${record.note ? `：${record.note}` : ''}`)
    }
  }

  return [...lines, ''].join('\n')
}

const LABEL_OF = {
  approved: '批准',
  rejected: '驳回',
  revised: '更新',
  criteria: '验收标准改过',
  contract: '契约指纹更新',
  migrated: '迁移：覆盖已自动分配',
  abandoned: '放弃',
}

/** 编号即身份：退役的编号只在这里留档，不再回到标准里。 */
function renderAcceptanceIds(entries) {
  if (entries.length === 0) return []

  return ['', '## 验收', '', ...entries.map((entry) => `- ${entry.id} ${entry.retired ? '退役' : '在'}`)]
}

function parseAcceptanceIds(body) {
  if (!body) return []

  const entries = []
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue

    const match = ACCEPTANCE_ID_LINE.exec(trimmed)
    if (!match) throw new Error(`验收编号记录里有一行认不出来：「${trimmed}」`)
    entries.push({ id: match[1], retired: match[2] === '退役' })
  }
  return entries
}

/** 契约：验收依据的文件指纹。批准时记下，验收前核对 —— 改了就说明证据不再可信。 */
function renderContract(entries) {
  if (entries.length === 0) return []

  return [
    '',
    '## 契约',
    '',
    ...entries.map((entry) => `- ${entry.path}${entry.hash ? ` ${entry.hash}` : ''}`),
  ]
}

const CONTRACT_LINE = /^- (.+?) ([0-9a-f]{4,64})$/

function parseContract(body) {
  if (!body) return []

  const entries = []
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue

    const match = CONTRACT_LINE.exec(trimmed)
    if (match) {
      entries.push({ path: normalizePath(match[1]), hash: match[2] })
      continue
    }
    if (trimmed.startsWith('- ')) {
      entries.push({ path: normalizePath(trimmed.slice(2).trim()), hash: '' })
      continue
    }

    throw new Error(`契约记录里有一行认不出来：「${trimmed}」`)
  }

  return entries
}

export function sortById(entries) {
  const number = (id) => Number.parseInt(id.replace(/^AC-/, ''), 10)
  return [...entries].sort((left, right) => number(left.id) - number(right.id))
}

/**
 * 把「上次见到的编号」与「这次文件里的编号」对一遍：
 * 消失的编号记为退役，退役的编号再出现就拒绝 —— 覆盖关系绑在编号上，
 * 编号被复用会让一条标准悄悄换掉身份。
 */
export function reconcileAcceptanceIds(previous, acceptance) {
  const current = new Set(acceptance.map((item) => item.id))
  const known = new Map(previous.map((entry) => [entry.id, entry.retired]))

  const reused = [...current].filter((id) => known.get(id) === true)
  if (reused.length > 0) {
    return {
      problem: `验收标准编号 ${reused.join('、')} 已经退役：删掉的编号不复用，请改用没出现过的号`,
    }
  }

  const entries = []
  for (const [id, retired] of known) {
    entries.push({ id, retired: retired || !current.has(id) })
  }
  for (const id of current) {
    if (!known.has(id)) entries.push({ id, retired: false })
  }

  return { ids: sortById(entries) }
}

/** 收尾验收记录：没有记录时就是空文件（新建/重置时用）。 */
export function renderAcceptanceRun(records) {
  return records.length === 0 ? '' : renderRecords(records)
}

export function renderAcceptance(items) {
  const blocks = items.map((item) => {
    const lines = [`## [${item.id}] ${item.text}`, '', `- 检查：${describeCheck(item.check)}`]

    if (item.check.kind === 'command') {
      lines.push(`- 期望退出码：${item.check.expectExit}`)
      if (item.check.output) lines.push(`- 输出匹配：${item.check.output}`)
      // 推断出来的宽容不写回文件：它不是用户声明的东西。
      if (item.check.allowEmptyOutput && !item.check.inferredEmptyOutput) {
        lines.push('- 允许空输出：是')
      }
    }
    if (item.check.kind === 'artifact' && item.check.match) {
      lines.push(`- 内容匹配：${item.check.match}`)
    }

    return lines.join('\n')
  })

  return ['# 验收标准', '', blocks.join('\n\n'), ''].join('\n')
}

/** 检查在文件里的一句话写法：人能读，也能被解析器还原。 */
export function describeCheck(check) {
  if (check?.kind === 'command') return `命令 ${check.command}`
  if (check?.kind === 'artifact') return `产物 ${check.path}`
  return '判断型'
}

/**
 * 给人看的检查说明。与 `describeCheck` 的区别只有一个：老文件没写输出断言时
 * 补一句「按旧文件宽容读」——这句话只说给用户看，不写回文件。
 * 展示面（状态文本、面板）都调这个，别各自拼。
 */
export function describeCheckForDisplay(check) {
  const base = describeCheck(check)
  return check?.inferredEmptyOutput ? `${base}（没写输出断言：按旧文件宽容读）` : base
}

/** 一个文件一行、一个依赖一行：不靠分隔符，所以路径里带逗号也不会被拆开。 */
export function renderPlan(parts) {
  const blocks = parts.map((part) => {
    const lines = [`## [${part.id}] ${part.title}`, '']

    const dependencies = part.dependsOn.length > 0 ? part.dependsOn : ['无']
    for (const dependency of dependencies) lines.push(`- 依赖：${dependency}`)

    lines.push(`- 证据：${part.evidence}`)
    const covers = part.covers.length > 0 ? part.covers : ['无']
    for (const cover of covers) lines.push(`- 覆盖：${cover}`)
    if (part.origin) lines.push(`- 来源：${part.origin}`)

    const files = part.files.length > 0 ? part.files : ['无']
    for (const file of files) lines.push(`- 文件：${file}`)

    return lines.join('\n')
  })

  return ['# 计划', '', blocks.join('\n\n'), ''].join('\n')
}

export function parseProject(source) {
  const nameMatch = /^#[ \t]+(.+)$/m.exec(source)
  if (!nameMatch) throw new Error('缺少标题行「# 项目名」')

  const phaseMatch = /^阶段[：:][ \t]*(\S+)[ \t]*$/m.exec(source)
  if (!phaseMatch) throw new Error('缺少「阶段：」行')

  const goal = sectionBody(source, '目标')
  if (!goal) throw new Error('缺少「## 目标」段')

  const { records, problem } = parseApprovals(source)
  const hashMatch = /^验收指纹[：:][ \t]*(\S+)[ \t]*$/m.exec(source)

  // 核对命令：有它的时候，收尾验收由插件自己跑一遍，不信文本。
  const verifyBody = sectionBody(source, '核对')
  const verifyMatch = verifyBody ? /^命令[：:][ \t]*(.+)$/m.exec(verifyBody) : null

  const formatMatch = /^格式[：:][ \t]*(\d+)[ \t]*$/m.exec(source)

  return {
    name: nameMatch[1].trim(),
    phase: phaseMatch[1],
    goal,
    approvals: records,
    approvalProblem: problem,
    acceptanceHash: hashMatch ? hashMatch[1] : '',
    verify: verifyMatch ? verifyMatch[1].trim() : '',
    acceptanceIds: parseAcceptanceIds(sectionBody(source, '验收')),
    // 没有这一行的是 v1 项目：只能看，要动先迁移。
    formatVersion: formatMatch ? Number(formatMatch[1]) : 0,
    contract: parseContract(sectionBody(source, '契约')),
    checkApprovals: parseCheckApprovals(sectionBody(source, '标准')),
  }
}

export function acceptanceFingerprint(acceptance) {
  // 只覆盖「编号 + 文字」：文字代表要什么，改它要重批整份计划。
  // 「怎么验」（检查）另有一把单条指纹，可以单独批准。
  const canonical = sortById(acceptance)
    .map((item) => `${item.id}\u0000${item.text}`)
    .join('\u0001')

  return createHash('sha256').update(canonical).digest('hex').slice(0, 16)
}

/** 一条标准的检查指纹：改它只影响这一条。 */
export function checkFingerprint(check) {
  return createHash('sha256').update(JSON.stringify(canonicalCheck(check))).digest('hex').slice(0, 16)
}

function canonicalCheck(check) {
  if (check?.kind === 'command') {
    return {
      kind: 'command',
      command: check.command,
      expectExit: check.expectExit,
      output: check.output,
      allowEmptyOutput: check.allowEmptyOutput === true,
    }
  }
  if (check?.kind === 'artifact') {
    return { kind: 'artifact', path: check.path, match: check.match }
  }
  return { kind: 'judgement' }
}

/** 每条标准的检查批准记录：指纹 + 批准时间。没有这一节的老项目按「全部已批准」读。 */
function renderCheckApprovals(entries) {
  if (entries.length === 0) return []

  return [
    '',
    '## 标准',
    '',
    ...entries.map((entry) => `- ${entry.id} ${entry.hash} ${entry.at} ${entry.chg || '-'}`),
  ]
}

const CHECK_APPROVAL_LINE = /^- (AC-\d+) ([0-9a-f]{4,64}) (\S+)(?: (\S+))?$/

function parseCheckApprovals(body) {
  if (!body) return []

  const entries = []
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue

    const match = CHECK_APPROVAL_LINE.exec(trimmed)
    if (!match) throw new Error(`检查批准记录里有一行认不出来：「${trimmed}」`)
    entries.push({ id: match[1], hash: match[2], at: match[3], chg: match[4] === '-' ? '' : (match[4] ?? '') })
  }

  return entries
}

/**
 * 审批记录按行读，认不出的一行不炸掉整个项目，而是记成 approvalProblem ——
 * 之后要靠它判断「计划到底批没批过」，所以也不许被忽略。
 */
function parseApprovals(source) {
  const body = sectionBody(source, '审批')
  if (!body) return { records: [], problem: '' }

  const records = []
  let problem = ''

  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue

    const match = APPROVAL_LINE.exec(trimmed)
    if (!match) {
      problem ||= `审批记录里有一行认不出来：「${trimmed}」`
      continue
    }

    records.push({
      at: match[1],
      kind:
        match[2] === '批准'
          ? 'approved'
          : match[2] === '驳回'
            ? 'rejected'
            : match[2] === '放弃'
              ? 'abandoned'
              : match[2] === '验收标准改过'
                ? 'criteria'
                : match[2] === '契约指纹更新'
                  ? 'contract'
                  : match[2] === '迁移：覆盖已自动分配'
                    ? 'migrated'
                    : 'revised',
      note: (match[3] ?? '').trim(),
    })
  }

  return { records, problem }
}

/** v1 的验收标准一行一条：读得出来，但只能当判断型标准用。 */
export function parseLegacyAcceptance(source) {
  if (source === null || source === undefined) throw new Error('缺少验收标准文件')

  const items = []
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const match = LEGACY_ACCEPTANCE_LINE.exec(trimmed)
    if (!match) throw new Error(`旧格式的验收标准里有一行认不出来：「${trimmed}」`)
    items.push({ id: `AC-${match[1]}`, text: match[2].trim(), check: { kind: 'judgement' } })
  }

  if (items.length === 0) throw new Error('验收标准里一条都没有')
  return items
}

export function parseAcceptance(source) {
  if (source === null || source === undefined) throw new Error('缺少验收标准文件')

  const items = []
  let current = null

  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed === '# 验收标准') continue

    const heading = ACCEPTANCE_HEADING.exec(trimmed)
    if (heading) {
      current = { id: heading[1], text: heading[2].trim(), check: { kind: '' } }
      items.push(current)
      continue
    }

    const field = ACCEPTANCE_FIELD.exec(trimmed)
    if (field && current) {
      applyAcceptanceField(current, field[1], field[2].trim())
      continue
    }

    throw new Error(`验收标准里有一行认不出来：「${trimmed}」`)
  }

  if (items.length === 0) throw new Error('验收标准里一条都没有')

  // 旧文件里的命令检查可能还没写输出断言：按「允许空输出」读，别让老项目直接读不出来。
  // 新建项目仍然走严格校验（startProject 那边不宽容）。
  // 但把它记成**推断**的：展示面要标出来，渲染时也不写回去 —— 否则等于替用户
  // 补了一条他从没声明过的宽容。
  for (const item of items) {
    if (item.check.kind === 'command' && !item.check.output && !item.check.allowEmptyOutput) {
      item.check.allowEmptyOutput = true
      item.check.inferredEmptyOutput = true
    }
  }

  const problem = checkAcceptance(items)
  if (problem) throw new Error(problem)

  return items
}

function applyAcceptanceField(item, name, value) {
  if (name === '检查') {
    if (value === '判断型') {
      item.check = { kind: 'judgement' }
      return
    }
    if (value.startsWith('命令 ')) {
      item.check = { kind: 'command', command: value.slice(3).trim(), expectExit: 0, output: '' }
      return
    }
    if (value.startsWith('产物 ')) {
      item.check = { kind: 'artifact', path: value.slice(3).trim(), match: '' }
      return
    }
    throw new Error(
      `验收标准 ${item.id} 的检查写法认不出来：「${value}」—— 写成「命令 …」「产物 …」或「判断型」`,
    )
  }

  if (item.check.kind === 'command') {
    if (name === '期望退出码') {
      const code = Number(value)
      item.check.expectExit = Number.isInteger(code) ? code : NaN
      return
    }
    if (name === '输出匹配') {
      item.check.output = value
      return
    }
    if (name === '允许空输出') {
      item.check.allowEmptyOutput = value === '是'
      return
    }
  }

  if (item.check.kind === 'artifact' && name === '内容匹配') {
    item.check.match = value
    return
  }

  throw new Error(`验收标准 ${item.id} 里出现了不属于这种检查的字段：「${name}」`)
}

export function parsePlan(source, evidenceTypes = EVIDENCE_TYPES, acceptance = [], { validate = true, contract = [] } = {}) {
  if (source === null || source === undefined) return []

  const parts = []
  let current = null

  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed === '# 计划') continue

    const heading = PART_HEADING.exec(trimmed)
    if (heading) {
      current = {
        id: heading[1],
        title: heading[2].trim(),
        origin: '',
        dependsOn: [],
        files: [],
        evidence: '',
        covers: [],
      }
      parts.push(current)
      continue
    }

    const field = PLAN_FIELD.exec(trimmed)
    if (field && current) {
      const value = field[2].trim()

      if (field[1] === '依赖') {
        if (value !== '无') current.dependsOn.push(value)
      } else if (field[1] === '证据') {
        if (current.evidence) throw new Error(`部分 ${current.id} 有多行「证据」`)
        current.evidence = value
      } else if (field[1] === '覆盖') {
        if (value !== '无') current.covers.push(value)
      } else if (field[1] === '来源') {
        current.origin = value
      } else if (value !== '无') {
        current.files.push(normalizePath(value))
      }

      continue
    }

    throw new Error(`计划里有一行认不出来：「${trimmed}」`)
  }

  // 读回时只校验格式：来源文件在提交那一刻校验过，之后被删了也只是引用失效。
  // 迁移旧计划时连覆盖校验都要跳过 —— 旧计划根本没有覆盖关系。
  if (validate) {
    const problem = validatePlan({ parts, hasOrigin: () => true, evidenceTypes, acceptance, contract })
    if (problem) throw new Error(problem)
  }

  return parts
}

function sectionBody(source, heading) {
  const marker = `## ${heading}`
  const lines = source.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === marker)
  if (start < 0) return ''

  const body = []
  for (let index = start + 1; index < lines.length; index += 1) {
    if (HEADING_LINE.test(lines[index])) break
    body.push(lines[index])
  }
  return body.join('\n').trim()
}