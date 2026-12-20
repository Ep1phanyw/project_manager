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
const ACCEPTANCE_FIELD = /^- (检查|期望退出码|输出匹配|允许空输出|内容匹配|证明了什么|没证明什么|请你看什么)[：:][ \t]*(.*)$/
const AC_ID = /^AC-\d+$/
const ACCEPTANCE_ID_LINE = /^- (AC-\d+) (在|退役)$/
const LEGACY_ACCEPTANCE_LINE = /^- \[AC-(\d+)\] (.*)$/
const PART_HEADING = /^## \[(P\d+)\] (.+)$/
const PLAN_FIELD = /^- (依赖|证据|覆盖|文件|来源)[：:](.*)$/
const APPROVAL_LINE = /^- (\S+) (批准|驳回|更新|验收标准改过|契约指纹更新|迁移：覆盖已自动分配|放弃)(?:[：:](.*))?$/
export const FORMAT_VERSION = 2
export const CLAIM_LIMIT = 300

/** 检查声明的字段名：接口里叫 proves / notProves / lookFor，写在文件与界面上叫「证明了什么」等。 */
export const CLAIM_LABELS = {
  proves: '证明了什么',
  notProves: '没证明什么',
  lookFor: '请你看什么',
}

/** 旧文件里一条声明都没写的检查：照读，但绝不能冒充已经说明白的新检查。 */
export const CLAIM_MISSING_TEXT = {
  machine: '未声明证明范围（旧检查）',
  judgement: '未写明请你看什么（旧检查）',
}

const CLAIM_KEYS = ['proves', 'notProves', 'lookFor']
const MACHINE_CLAIM_KEYS = ['proves', 'notProves']
const FIELD_TO_CLAIM = {
  证明了什么: 'proves',
  没证明什么: 'notProves',
  请你看什么: 'lookFor',
}

/** 一条检查按类型必须带哪些声明：命令 / 产物两项，判断型只有「请你看什么」。 */
export function claimKeysFor(kind) {
  if (kind === 'judgement') return ['lookFor']
  if (kind === 'command' || kind === 'artifact') return MACHINE_CLAIM_KEYS
  return []
}

/**
 * 检查声明给界面看的唯一形状：`[{ key, label, text, missing }]`。
 *
 * 状态文本、面板详情、计划批准卡与命令行批准材料都读这一份 —— 旧检查缺声明时
 * 一定要带「（旧检查）」那句，不能在这些地方各自拼一份措辞。
 */
export function claimsOf(check) {
  if (check?.kind === 'judgement') {
    const text = check.lookFor
    if (typeof text === 'string' && text.trim() !== '') {
      return [{ key: 'lookFor', label: CLAIM_LABELS.lookFor, text, missing: false }]
    }
    return [
      {
        key: 'lookFor',
        label: CLAIM_LABELS.lookFor,
        text: CLAIM_MISSING_TEXT.judgement,
        missing: true,
      },
    ]
  }

  const rows = []
  for (const key of MACHINE_CLAIM_KEYS) {
    const text = check?.[key]
    if (typeof text === 'string' && text.trim() !== '') {
      rows.push({ key, label: CLAIM_LABELS[key], text, missing: false })
    }
  }
  if (rows.length > 0) return rows

  return MACHINE_CLAIM_KEYS.map((key) => ({
    key,
    label: CLAIM_LABELS[key],
    text: CLAIM_MISSING_TEXT.machine,
    missing: true,
  }))
}

/** 这条检查的声明是不是全缺（旧文件）。缺一半的非法文件在解析时就被拒了。 */
export function claimsMissing(check) {
  return claimKeysFor(check?.kind).some(
    (key) => typeof check?.[key] !== 'string' || check[key].trim() === '',
  )
}

/** 整体核对缺了哪几项声明（给人看的标签）；空数组表示写全了。 */
export function missingOverallClaims(check) {
  if (!check) return []
  return claimKeysFor('command')
    .filter((key) => typeof check[key] !== 'string' || check[key].trim() === '')
    .map((key) => CLAIM_LABELS[key])
}

/**
 * 整体核对给展示面看的唯一形状：命令、检查说明与声明原文。
 * 状态、面板标准区、计划批准卡都读这一份，别各自再拼「（旧检查）」。
 */
export function overallCheckView(check) {
  if (!check?.command) return null
  return {
    command: check.command,
    check: describeCheckForDisplay(check),
    claims: claimsOf(check),
    missing: claimsMissing(check),
  }
}

/**
 * 缺声明的标准点名：`[{ id, label, fields }]`。
 * 给批准前的校验与展示面用，不改任何状态。
 */
export function missingClaimItems(acceptance) {
  const out = []
  for (const item of acceptance ?? []) {
    const fields = claimKeysFor(item.check?.kind).filter((key) => {
      const text = item.check?.[key]
      return typeof text !== 'string' || text.trim() === ''
    })
    if (fields.length > 0) {
      out.push({
        id: item.id,
        text: item.text,
        label: `${item.id}「${item.text}」`,
        fields: fields.map((key) => CLAIM_LABELS[key]),
      })
    }
  }
  return out
}

/** 缺声明的可读点名：空串表示每条检查都写全了声明。 */
export function missingClaimsProblem(acceptance) {
  const missing = missingClaimItems(acceptance)
  if (missing.length === 0) return ''
  return missing
    .map((item) => `验收标准 ${item.label} 的检查缺少「${item.fields.join('」「')}」`)
    .join('；')
}

export function checkAcceptance(items, { allowMissingClaims = false } = {}) {
  if (items.length === 0) return '至少要有一条验收标准'

  const ids = new Set()
  for (const item of items) {
    const label = item.id ? `${item.id}「${item.text.slice(0, 12)}」` : `「${item.text.slice(0, 12)}」`

    if (!AC_ID.test(item.id)) return `验收标准编号「${item.id}」不合法，应形如 AC-1`
    if (ids.has(item.id)) return `验收标准编号重复：${item.id}`
    ids.add(item.id)

    if (!item.text) return `验收标准 ${label} 缺少正文`
    if (/[\r\n]/.test(item.text)) return `验收标准不能包含换行：${label}`

    const problem = checkCriterionCheck(item, label, { allowMissingClaims })
    if (problem) return problem
  }

  return ''
}

/**
 * 每条标准都要能回答「怎么核对」。回答不了，要么写检查，要么明确标成判断型 ——
 * 缺了这两者，验收就只能靠模型自己说。
 */
function checkCriterionCheck(item, label, { allowMissingClaims = false } = {}) {
  const check = item.check ?? {}

  if (!check.kind) {
    return `验收标准 ${label} 没有检查：给它一条命令、一条产物断言，或者标成判断型`
  }

  if (check.kind === 'judgement') {
    return checkClaimProblem(check, `验收标准 ${label} 的检查`, { allowMissingClaims })
  }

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
    return (
      regexProblem(check.output, `验收标准 ${label} 的输出匹配`) ||
      checkClaimProblem(check, `验收标准 ${label} 的检查`, { allowMissingClaims })
    )
  }

  if (check.kind === 'artifact') {
    if (!check.path) return `验收标准 ${label} 的产物路径是空的`
    if (/[\r\n]/.test(check.path)) return `验收标准 ${label} 的产物路径不能包含换行`
    return (
      regexProblem(check.match, `验收标准 ${label} 的内容匹配`) ||
      checkClaimProblem(check, `验收标准 ${label} 的检查`, { allowMissingClaims })
    )
  }

  return `验收标准 ${label} 的检查类型「${check.kind}」不认识；只接受 command / artifact / judgement`
}

/** 声明文本本身的结构校验：类型、单行、非空、长度。语义好坏不在这里判。 */
function claimTextProblem(value, what) {
  if (typeof value !== 'string') return `${what}必须是文字`
  if (/[\r\n]/.test(value)) return `${what}不能包含换行`
  if (value.length > CLAIM_LIMIT) return `${what}太长了（最多 ${CLAIM_LIMIT} 字）`
  if (value.trim() === '') return `${what}不能为空`
  return ''
}

/**
 * 一条检查的声明是否合法。缺几项、多一项、哪一项不合法，都要点名到标准与字段。
 * `allowMissingClaims` 只给旧文件读入用：一项声明字段都没出现时放过，出现一项就按完整规则查。
 */
function checkClaimProblem(check, subject, { allowMissingClaims = false } = {}) {
  const expected = claimKeysFor(check.kind)
  if (expected.length === 0) return ''

  const extras = CLAIM_KEYS.filter(
    (key) => !expected.includes(key) && check[key] !== undefined && check[key] !== null,
  )
  if (extras.length > 0) {
    return `${subject}出现了不属于这种检查的声明「${CLAIM_LABELS[extras[0]]}」`
  }

  const present = expected.filter((key) => check[key] !== undefined && check[key] !== null)
  if (present.length === 0) {
    if (allowMissingClaims) return ''
    return `${subject}缺少声明「${expected.map((key) => CLAIM_LABELS[key]).join('」「')}」`
  }

  for (const key of expected) {
    const what = `${subject}声明「${CLAIM_LABELS[key]}」`
    if (check[key] === undefined || check[key] === null) return `${what}没写`
    const problem = claimTextProblem(check[key], what)
    if (problem) return problem
  }
  return ''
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
    return withNormalizedClaims(
      {
        kind,
        command: trimmedText(check?.command),
        expectExit: normalizeExitCode(check?.expectExit),
        output: trimmedText(check?.output),
        allowEmptyOutput: check?.allowEmptyOutput === true,
      },
      check,
    )
  }

  if (kind === 'artifact') {
    return withNormalizedClaims(
      { kind, path: trimmedText(check?.path), match: trimmedText(check?.match) },
      check,
    )
  }

  if (kind === 'judgement') return withNormalizedClaims({ kind }, check)

  return { kind }
}

/**
 * 声明原样保留在检查对象上；非文字的值留着，好让校验点名「类型不符」，
 * 而不是被 trimmedText 悄悄当成没写。不属于这种检查的声明也留着，由校验拒绝。
 */
function withNormalizedClaims(target, check) {
  for (const key of CLAIM_KEYS) {
    const value = check?.[key]
    if (value === undefined || value === null) continue
    target[key] = typeof value === 'string' ? value.trim() : value
  }
  return target
}

const VERIFY_FIELDS = ['kind', 'command', 'proves', 'notProves']

/**
 * 整体核对（项目级命令检查）的结构校验：命令 + 两项声明。
 * 与验收标准上的命令检查共用同一套声明规则；不收没有声明的纯命令字符串。
 */
export function checkVerify(value, { allowMissingClaims = false } = {}) {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') {
    return '整体核对要传一个检查对象：命令 + 「证明了什么」「没证明什么」两项声明，不能只传一条命令'
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    return '整体核对要传一个检查对象：命令 + 「证明了什么」「没证明什么」两项声明'
  }
  const extras = Object.keys(value).filter((key) => !VERIFY_FIELDS.includes(key))
  if (extras.length > 0) {
    return `整体核对只接受命令与两项声明，不接受字段「${extras[0]}」；退出码固定按 0 判通过或失败`
  }
  if (value.kind !== undefined && value.kind !== 'command') {
    return `整体核对只能是命令检查，不接受「${value.kind}」`
  }
  if (typeof value.command !== 'string' || value.command.trim() === '') {
    return '整体核对的检查命令是空的'
  }
  const command = value.command.trim()
  if (/[\r\n]/.test(command)) return '整体核对命令不能包含换行'
  if (command.length > 300) return '整体核对命令太长了，写进脚本里再调用它'
  // 整体核对总是命令检查：kind 可以省略，但声明规则按 command 那套查。
  return checkClaimProblem({ ...value, kind: 'command' }, '整体核对的检查', { allowMissingClaims })
}

/** 把通过校验的整体核对输入收成存盘/回读用的形状；声明原样保留（只去首尾空白）。 */
export function normalizeVerify(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) return value
  return withNormalizedClaims(
    { kind: 'command', command: trimmedText(value.command) },
    value,
  )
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
  verifyApproval,
  acceptanceIds = [],
  contract = [],
  checkApprovals = [],
}) {
  const lines = ['# ' + name, '', `阶段：${phase}`, `格式：${FORMAT_VERSION}`]
  if (acceptanceHash) lines.push(`验收指纹：${acceptanceHash}`)
  // 整体核对有自己的一把批准指纹：不占 AC 编号，也不进 `## 标准`。
  if (verifyApproval) lines.push(`整体核对批准：${verifyApproval.hash} ${verifyApproval.at}`)
  lines.push('', '## 目标', '', goal)

  if (verify) {
    lines.push('', '## 核对', '', `命令：${verify.command}`)
    if (typeof verify.proves === 'string' && verify.proves) lines.push(`证明了什么：${verify.proves}`)
    if (typeof verify.notProves === 'string' && verify.notProves) {
      lines.push(`没证明什么：${verify.notProves}`)
    }
  }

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

    // 声明排在所有执行字段之后，顺序固定；旧检查没有声明时照旧不写。
    if (item.check.kind === 'judgement') {
      if (typeof item.check.lookFor === 'string' && item.check.lookFor) {
        lines.push(`- 请你看什么：${item.check.lookFor}`)
      }
    } else if (item.check.kind === 'command' || item.check.kind === 'artifact') {
      if (typeof item.check.proves === 'string' && item.check.proves) {
        lines.push(`- 证明了什么：${item.check.proves}`)
      }
      if (typeof item.check.notProves === 'string' && item.check.notProves) {
        lines.push(`- 没证明什么：${item.check.notProves}`)
      }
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

  // 整体核对：有它的时候，收尾验收由插件自己跑一遍，不信文本。
  // 旧文件只有命令时可读（声明缺失留给展示与闸门点名）；写了任一声明就必须写全。
  const verify = parseVerifySection(sectionBody(source, '核对'))
  const verifyApproval = parseVerifyApproval(source)

  const formatMatch = /^格式[：:][ \t]*(\d+)[ \t]*$/m.exec(source)

  return {
    name: nameMatch[1].trim(),
    phase: phaseMatch[1],
    goal,
    approvals: records,
    approvalProblem: problem,
    acceptanceHash: hashMatch ? hashMatch[1] : '',
    verify,
    verifyApproval,
    acceptanceIds: parseAcceptanceIds(sectionBody(source, '验收')),
    // 没有这一行的是 v1 项目：只能看，要动先迁移。
    formatVersion: formatMatch ? Number(formatMatch[1]) : 0,
    contract: parseContract(sectionBody(source, '契约')),
    checkApprovals: parseCheckApprovals(sectionBody(source, '标准')),
  }
}

/** 整体核对自己的批准记录：一行「整体核对批准：<指纹> <时间>」。 */
function parseVerifyApproval(source) {
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('整体核对批准')) continue
    const match = /^整体核对批准[：:][ \t]*([0-9a-f]{4,64})[ \t]+(\S+)[ \t]*$/.exec(trimmed)
    if (!match) throw new Error(`整体核对批准记录里有一行认不出来：「${trimmed}」`)
    return { hash: match[1], at: match[2] }
  }
  return null
}

/**
 * 解析 `## 核对` 那一段。
 *
 * - 只有命令行（旧文件）：照读成「没有声明」的整体核对，由展示面标旧检查；
 * - 写了任一声明：必须两项齐全、写在命令之后、各一条，否则整份项目读不出来；
 * - 没有任何命令行（或根本没这一段）：没有整体核对。
 */
function parseVerifySection(body) {
  if (!body) return null

  let command = null
  let sawClaim = false
  let claimBeforeCommand = false
  const claims = {}

  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue

    const commandMatch = /^命令[：:][ \t]*(.*)$/.exec(trimmed)
    if (commandMatch) {
      if (command !== null) throw new Error('整体核对的「命令：」重复了')
      command = commandMatch[1].trim()
      continue
    }

    const claimMatch = /^(证明了什么|没证明什么)[：:][ \t]*(.*)$/.exec(trimmed)
    if (claimMatch) {
      const key = FIELD_TO_CLAIM[claimMatch[1]]
      if (command === null) claimBeforeCommand = true
      if (Object.hasOwn(claims, key)) {
        throw new Error(`整体核对的检查声明「${claimMatch[1]}」重复了`)
      }
      claims[key] = claimMatch[2].trim()
      sawClaim = true
      continue
    }
    if (/^请你看什么[：:]/.test(trimmed)) {
      throw new Error('整体核对是命令检查，只接受「证明了什么」「没证明什么」两项声明')
    }

    // 其它行忽略：旧的 `## 核对` 里允许有人写的备注，不因为升级就读不出来。
  }

  if (claimBeforeCommand) throw new Error('整体核对的声明要写在「命令：」行之后')
  if (command === null) {
    if (sawClaim) throw new Error('整体核对写了声明却没有「命令：」行')
    return null
  }

  const verify = { kind: 'command', command, ...claims }
  // 只要出现任一声明，就必须完整合法；一条都没写的旧文件允许缺声明。
  const problem = checkVerify(verify, { allowMissingClaims: !sawClaim })
  if (problem) throw new Error(problem)
  return verify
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
      ...claimPartOf(check, MACHINE_CLAIM_KEYS),
    }
  }
  if (check?.kind === 'artifact') {
    return {
      kind: 'artifact',
      path: check.path,
      match: check.match,
      ...claimPartOf(check, MACHINE_CLAIM_KEYS),
    }
  }
  return { kind: 'judgement', ...claimPartOf(check, ['lookFor']) }
}

/**
 * 只有写了的声明才进规范化形状：旧的无声明检查因此保持 0.8.1 的指纹不变，
 * 不会因为升级插件就把旧批准判成「检查变了」。有声明就一起算进指纹。
 */
function claimPartOf(check, keys) {
  const out = {}
  for (const key of keys) {
    if (typeof check?.[key] === 'string' && check[key] !== '') out[key] = check[key]
  }
  return out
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

  // 旧文件可能一条声明都没写：照读并标成「旧检查」。但只要某条写了任一声明，
  // 就必须按完整规则合法 —— 读不出半句，免得半套声明冒充完整声明。
  const problem = checkAcceptance(items, { allowMissingClaims: true })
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

  const claimKey = FIELD_TO_CLAIM[name]
  if (claimKey) {
    const kind = item.check.kind
    if (!kind) {
      throw new Error(`验收标准 ${item.id} 的声明「${name}」要写在该检查的「检查：」行之后`)
    }
    if (kind === 'judgement' && claimKey !== 'lookFor') {
      throw new Error(`验收标准 ${item.id} 的判断型检查不接受声明「${name}」：它只写「请你看什么」`)
    }
    if (kind !== 'judgement' && claimKey === 'lookFor') {
      throw new Error(
        `验收标准 ${item.id} 的这种检查只写「证明了什么」「没证明什么」，不接受声明「${name}」`,
      )
    }
    if (Object.hasOwn(item.check, claimKey)) {
      throw new Error(`验收标准 ${item.id} 的检查声明「${name}」重复了`)
    }
    item.check[claimKey] = value
    return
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
