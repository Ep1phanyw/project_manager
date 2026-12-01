/**
 * 部分记录：每次派分子对话的结果都留一条，按部分分组。
 *
 * 关键约束：子对话给的文本（摘要、证据、阻塞原因）全部缩进写入，
 * 而结构行（## 标题、- 字段、### 小节）只在顶格时才被识别。
 * 所以子对话写不出合法结构行 —— 既写不坏文件，也伪造不了别的部分的记录。
 */

const RECORD_HEADING = /^## \[([A-Z]+[0-9]*)\] 第 (\d+) 次 · (\S+)$/
const RECORD_FIELD = /^- (状态|子会话|情形|越界|实例)[：:](.*)$/
const CHECK_ITEM = /^  - (AC-\d+) (通过|不通过)：(.*)$/
const REVIEW_ITEM = /^  - (架构|标准|规格)[：:](.*)$/

/**
 * 子对话三段审查的轴：架构 / 标准 / 规格。
 *
 * 键名与给人看的名字只在这里写一次 —— 落盘格式（本文件）、回报校验
 * （report-rules.js）与两个展示面（format.js / panel-data.js）都从这里取。
 * 键同时是 `review` 对象的字段名，所以顺序即展示顺序。
 */
export const REVIEW_AXES = Object.freeze([
  { key: 'architecture', label: '架构' },
  { key: 'standards', label: '标准' },
  { key: 'spec', label: '规格' },
])

/** 空的三段审查：老记录没有这一节，读出来就是它。 */
export function emptyReview() {
  return { architecture: [], standards: [], spec: [] }
}

/** 把任意来路的 review 归一成三轴字符串数组；缺的轴给空数组。 */
export function normalizeReview(review) {
  const source = review && typeof review === 'object' && !Array.isArray(review) ? review : {}
  const out = emptyReview()
  for (const axis of REVIEW_AXES) {
    const value = source[axis.key]
    out[axis.key] = Array.isArray(value)
      ? value.map((item) => String(item ?? '').trim()).filter(Boolean)
      : []
  }
  return out
}

/** 有没有任何一轴写了东西：三轴全空就不写 `### 审查` 这一节。 */
export function hasReview(review) {
  return REVIEW_AXES.some((axis) => (review?.[axis.key]?.length ?? 0) > 0)
}

export const RECORD_STATUS = {
  running: 'running',
  done: 'done',
  needsUserVerification: 'needs-user-verification',
  blocked: 'blocked',
  failed: 'failed',
  invalid: 'invalid',
  accepted: 'accepted',
  returned: 'returned',
  confirmed: 'confirmed',
  declined: 'declined',
  resolved: 'resolved',
}

/**
 * 读状态时派生出来的「部分状态」：文件里没有这些值，是读的时候算出来的。
 *
 * 它们同时被裁决、展示与调度消费，所以只能有这一份定义 —— 各写一份字面量，
 * 加一个状态时就会有一处漏改。
 */
export const DERIVED_STATUS = {
  interrupted: 'interrupted',
  needsReverify: 'needs-reverify',
  unverifiedAcceptance: 'unverified-acceptance',
}

/** 验收结论、用户裁决与在飞记录都不是派分结果 —— 轮次不该数它们。 */
const VERDICTS = new Set([
  RECORD_STATUS.running,
  RECORD_STATUS.accepted,
  RECORD_STATUS.returned,
  RECORD_STATUS.confirmed,
  RECORD_STATUS.declined,
  RECORD_STATUS.resolved,
])

export function isVerdictStatus(status) {
  return VERDICTS.has(status)
}

/** 状态的给人看的说法，这里是唯一一份。 */
export const STATUS_LABELS = {
  running: '在飞',
  done: '候选完成',
  'needs-user-verification': '待确认',
  blocked: '阻塞',
  failed: '子对话出错',
  invalid: '回报不合规',
  accepted: '验收通过',
  returned: '验收不通过',
  confirmed: '用户已确认',
  declined: '用户打回',
  resolved: '用户已处理阻塞',
}

export function renderRecords(records) {
  if (records.length === 0) return '# 部分记录\n'

  const blocks = records.map((record) => {
    const lines = [
      `## [${record.partId}] 第 ${record.attempt} 次 · ${record.at}`,
      '',
      `- 状态：${record.status}`,
    ]

    if (record.sessionId) lines.push(`- 子会话：${record.sessionId}`)
    if (record.pid) lines.push(`- 实例：${record.pid}`)
    if (record.condition) lines.push(`- 情形：${record.condition}`)
    // 「查了没越界」与「没查成」不是一回事：后者也要写下来，否则读的人会当成干净。
    if (record.stray?.length > 0 || record.strayUnreliable || record.strayUnchecked) {
      const note = record.strayUnchecked
        ? '（没查成）'
        : record.strayUnreliable
          ? '（并行期间不可靠）'
          : ''
      lines.push(`- 越界：${record.stray?.join('、') ?? ''}${note}`)
    }

    // 验收结论的说明不是「摘要」，是一句话理由，换个标题免得读混。
    // 优先写理由：老记录没有这个字段时，退回当时抄进来的那段摘要。
    const isVerdict = VERDICTS.has(record.status)
    const body = isVerdict ? record.reason || record.summary : record.summary
    if (body) {
      lines.push('', isVerdict ? '### 理由' : '### 摘要', '', indentBody(body, '  '))
    }

    if (record.evidence.length > 0) {
      lines.push('', '### 证据', '')
      for (const item of record.evidence) lines.push(indentItem(item))
    }

    // 子对话的三段审查：只记录、不当证据。三轴全空（老记录，或回报里没写）就不写这一节。
    const review = normalizeReview(record.review)
    if (hasReview(review)) {
      lines.push('', '### 审查', '')
      for (const axis of REVIEW_AXES) {
        for (const item of review[axis.key]) lines.push(indentReview(axis.label, item))
      }
    }

    // 检查是插件自己跑出来的：哪条标准、过没过、原始输出。事后逐条复核靠它。
    if (record.checks?.length > 0) {
      lines.push('', '### 检查', '')
      for (const item of record.checks) lines.push(renderCheck(item))
    }

    if (record.blockedReason) {
      lines.push('', '### 阻塞原因', '', indentBody(record.blockedReason, '  '))
    }

    return lines.join('\n')
  })

  return ['# 部分记录', '', blocks.join('\n\n'), ''].join('\n')
}

export function parseRecords(source) {
  if (source === null || source === undefined) return []

  const records = []
  let current = null
  let section = ''
  // 审查小节的续行要挂回「最近一条」—— 三轴交错出现时也认得出是谁的续行。
  let reviewAxis = ''

  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) continue

    if (!line.startsWith(' ')) {
      section = handleStructural({ line, records, current, section })
      current = records[records.length - 1] ?? null
      reviewAxis = ''
      continue
    }

    if (!current) throw new Error(`部分记录里有一行认不出来：「${line.trim()}」`)

    if (section === 'summary') {
      current.summary = appendLine(current.summary, line.slice(2))
      continue
    }

    if (section === 'reason') {
      current.reason = appendLine(current.reason, line.slice(2))
      // 磁盘上裁决记录只有「理由」这一节：摘要与理由都收下这段文字。
      // 旧记录里它本来是当时抄进去的摘要 —— 当理由显示，胜过空着。
      current.summary = appendLine(current.summary, line.slice(2))
      continue
    }

    if (section === 'blocked') {
      current.blockedReason = appendLine(current.blockedReason, line.slice(2))
      continue
    }

    if (section === 'review') {
      const item = REVIEW_ITEM.exec(line)
      if (item) {
        const axis = REVIEW_AXES.find((candidate) => candidate.label === item[1])
        reviewAxis = axis.key
        current.review[reviewAxis].push(item[2])
        continue
      }
      if (line.startsWith('    ') && reviewAxis) {
        const items = current.review[reviewAxis]
        const index = items.length - 1
        items[index] = appendLine(items[index], line.slice(4))
        continue
      }
      throw new Error(`审查里有一行认不出来：「${line.trim()}」`)
    }

    if (section === 'evidence') {
      if (line.startsWith('  - ')) {
        current.evidence.push(line.slice(4))
        continue
      }
      if (line.startsWith('    ') && current.evidence.length > 0) {
        const index = current.evidence.length - 1
        current.evidence[index] = appendLine(current.evidence[index], line.slice(4))
        continue
      }
      throw new Error(`证据里有一行认不出来：「${line.trim()}」`)
    }

    if (section === 'checks') {
      const item = CHECK_ITEM.exec(line)
      if (item) {
        current.checks.push({ id: item[1], ok: item[2] === '通过', detail: item[3] })
        continue
      }
      if (line.startsWith('    ') && current.checks.length > 0) {
        const last = current.checks[current.checks.length - 1]
        last.detail = appendLine(last.detail, line.slice(4))
        continue
      }
      throw new Error(`检查里有一行认不出来：「${line.trim()}」`)
    }

    throw new Error(`部分记录里有一行认不出来：「${line.trim()}」`)
  }

  for (const record of records) {
    if (!record.status) throw new Error(`部分 ${record.partId} 第 ${record.attempt} 次没有状态`)
  }

  return records
}

/** 顶格行只可能是结构行；返回新的小节状态。 */
function handleStructural({ line, records, current, section }) {
  if (line === '# 部分记录') return ''

  const heading = RECORD_HEADING.exec(line)
  if (heading) {
    records.push({
      partId: heading[1],
      attempt: Number(heading[2]),
      at: heading[3],
      status: '',
      sessionId: '',
      pid: '',
      condition: '',
      summary: '',
      reason: '',
      evidence: [],
      checks: [],
      review: emptyReview(),
      blockedReason: '',
      stray: [],
      strayUnchecked: false,
      strayUnreliable: false,
    })
    return ''
  }

  if (line === '### 摘要') return 'summary'
  if (line === '### 理由') return 'reason'
  if (line === '### 证据') return 'evidence'
  if (line === '### 审查') return 'review'
  if (line === '### 检查') return 'checks'
  if (line === '### 阻塞原因') return 'blocked'

  if (!current) throw new Error(`部分记录里有一行认不出来：「${line}」`)

  const field = RECORD_FIELD.exec(line)
  if (!field) throw new Error(`部分记录里有一行认不出来：「${line}」`)

  if (field[1] === '状态') current.status = field[2].trim()
  else if (field[1] === '子会话') current.sessionId = field[2].trim()
  else if (field[1] === '实例') current.pid = field[2].trim()
  else if (field[1] === '越界') {
    let raw = field[2].trim()
    current.strayUnchecked = raw.includes('（没查成）')
    current.strayUnreliable = raw.includes('（并行期间不可靠）')
    raw = raw.replace('（没查成）', '').replace('（并行期间不可靠）', '')
    current.stray = raw
      .split('、')
      .map((item) => item.trim())
      .filter(Boolean)
  }
  else current.condition = field[2].trim()

  return section
}

function appendLine(text, line) {
  return text ? `${text}\n${line}` : line
}

function indentBody(text, prefix) {
  return text
    .split(/\r?\n/)
    .map((line) => (line ? prefix + line : ''))
    .join('\n')
}

function indentItem(item) {
  return item
    .split(/\r?\n/)
    .map((line, index) => {
      if (index === 0) return `  - ${line}`
      return line ? `    ${line}` : ''
    })
    .join('\n')
}

/** 审查条目按轴前缀写：`  - 架构：…`，续行四空格 —— 和子对话文本不能伪造结构行一致。 */
function indentReview(label, item) {
  const [first, ...rest] = String(item).split(/\r?\n/)
  const lines = [`  - ${label}：${first}`]
  for (const line of rest) lines.push(line ? `    ${line}` : '')
  return lines.join('\n')
}

function renderCheck(item) {
  const [first, ...rest] = String(item.detail ?? '').split(/\r?\n/)
  const lines = [`  - ${item.id} ${item.ok ? '通过' : '不通过'}：${first ?? ''}`]
  for (const line of rest) lines.push(line ? `    ${line}` : '')
  return lines.join('\n')
}
