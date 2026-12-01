/**
 * 计划的规则：部分编号、依赖成环、文件集重叠、覆盖关系。
 *
 * 只认数据，不碰存储、不渲染 —— 所以能直接喂数据测（见 test/plan-rules.test.js）。
 */

import { listOf, normalizePath, trimmedText } from './text.js'

const PART_ID = /^P\d+$/
const AC_ID = /^AC-\d+$/

/** 只认可复现的证据类型；「我确认过了」不在其中。 */
export const EVIDENCE_TYPES = ['test', 'build', 'command', 'artifact']

/**
 * 一个部分的定义指纹。
 *
 * 改计划时只有指纹没变的部分才沿用旧记录 —— 否则一条旧的「验收通过」
 * 会冒充新定义的完成。文件和依赖的顺序不算变化。
 */
export function fingerprint(part) {
  return JSON.stringify([
    part.id,
    part.title,
    part.origin,
    [...part.files].sort(),
    [...part.dependsOn].sort(),
    part.evidence,
    [...part.covers].sort(),
  ])
}

export function normalizeParts(value) {
  if (!Array.isArray(value)) return []
  return value.map((item, index) => ({
    id: trimmedText(item?.id) || `P${index + 1}`,
    title: trimmedText(item?.title),
    origin: trimmedText(item?.origin),
    dependsOn: listOf(item?.dependsOn),
    files: listOf(item?.files).map(normalizePath),
    evidence: trimmedText(item?.evidence),
    // 覆盖是这部分对应哪几条验收标准：去重，但保留顺序。
    covers: [...new Set(listOf(item?.covers))],
  }))
}

export function validatePlan(input) {
  const {
    parts,
    hasOrigin,
    slug = '',
    evidenceTypes = EVIDENCE_TYPES,
    acceptance,
    contract = [],
  } = input ?? {}

  // 参数用对象传：调用点漏传时这里能指名道姓，而不是在某个分支里
  // 抛一句「hasOrigin is not a function」。
  if (!Array.isArray(parts)) throw new Error('validatePlan: parts 必须是数组')
  if (typeof hasOrigin !== 'function') {
    throw new Error('validatePlan: hasOrigin 必须是函数 —— 调用点漏传了')
  }
  if (!Array.isArray(acceptance)) {
    throw new Error('validatePlan: acceptance 必须是数组 —— 调用点漏传了')
  }

  if (parts.length === 0) return '计划里至少要有一个部分'

  const ids = new Set()
  for (const part of parts) {
    if (!PART_ID.test(part.id)) return `部分的编号「${part.id}」不合法，应形如 P1`
    if (ids.has(part.id)) return `部分编号重复：${part.id}`
    ids.add(part.id)
  }

  for (const part of parts) {
    if (!part.title) return `部分 ${part.id} 缺少标题`
    if (/[\r\n]/.test(part.title)) {
      return `部分 ${part.id} 的标题不能包含换行：那会把计划文件写坏`
    }
    if (part.files.length === 0) return `部分 ${part.id} 没有声明涉及的文件集`
    for (const file of part.files) {
      if (/[\r\n]/.test(file)) return `部分 ${part.id} 的文件路径不能包含换行`
      // 「无」是渲染时的占位符，用户真写它会被解析器丢掉，计划就永远读不回来。
      if (file === '无') return `部分 ${part.id} 的文件路径不能写成「无」`

      // 验收依据不许改：改了，检查通过也说明不了什么。
      const touched = contract.find((entry) => pathsOverlap(file, entry.path))
      if (touched) {
        return `部分 ${part.id} 要改契约文件「${touched.path}」：验收依据不许动，换个活法`
      }
    }
    if (!evidenceTypes.includes(part.evidence)) {
      return `部分 ${part.id} 的证据类型「${part.evidence}」不认识；只接受 ${evidenceTypes.join(' / ')}`
    }
    if (part.origin && !hasOrigin(part.origin, slug)) {
      return `部分 ${part.id} 指向的来源「${part.origin}」找不到：先确认 .scratch/ 里的文件名`
    }
  }

  for (const part of parts) {
    for (const dependency of part.dependsOn) {
      if (dependency === '无') return `部分 ${part.id} 的依赖不能写成「无」`
      if (!ids.has(dependency)) return `部分 ${part.id} 依赖了不存在的部分 ${dependency}`
    }
  }

  // 覆盖：每条标准都得有人管。没人管的标准不是「默认通过」，是计划缺陷。
  const criteria = new Map(acceptance.map((item) => [item.id, item]))
  const covered = new Set()

  for (const part of parts) {
    for (const cover of part.covers) {
      if (!AC_ID.test(cover)) {
        return `部分 ${part.id} 的覆盖编号「${cover}」不合法，应形如 AC-1`
      }
      if (!criteria.has(cover)) {
        return `部分 ${part.id} 覆盖了不存在的验收标准 ${cover}：先看看 acceptance.md 里有哪些编号`
      }
      covered.add(cover)
    }
  }

  for (const criterion of acceptance) {
    if (covered.has(criterion.id)) continue
    return `验收标准 ${criterion.id}「${criterion.text}」没有任何部分覆盖：要么把它归给一个部分，要么把它删掉`
  }

  const byId = new Map(parts.map((part) => [part.id, part]))
  const cycle = findCycle(parts, byId)
  if (cycle) return `依赖成环：${cycle.join(' → ')}`

  const overlapping = overlappingPairs(parts)
  if (overlapping.length === 0) return ''

  const ancestorsOf = memoizedAncestors(byId)

  for (const { first, second, file } of overlapping) {
    const ordered =
      ancestorsOf(first.id).has(second.id) || ancestorsOf(second.id).has(first.id)
    if (!ordered) {
      return `部分 ${first.id} 与 ${second.id} 都改 ${file}，却没有先后关系（${first.id} → ${second.id} 或 ${second.id} → ${first.id}）`
    }
  }

  return ''
}

function overlappingPairs(parts) {
  const pairs = []

  for (let left = 0; left < parts.length; left += 1) {
    for (let right = left + 1; right < parts.length; right += 1) {
      const first = parts[left]
      const second = parts[right]
      const shared = first.files.find((one) =>
        second.files.some((other) => pathsOverlap(one, other)),
      )
      if (shared) pairs.push({ first, second, file: shared })
    }
  }

  return pairs
}

/**
 * 两条路径是否落在同一片地方。
 * 相等算重叠，目录与它下面的文件也算 —— 计划里写 `src/auth/` 和 `src/auth/login.js`
 * 的两个部分如果并行，一样会互相踩。
 */
export function pathsOverlap(one, other) {
  if (one === other) return true
  return one.startsWith(other + '/') || other.startsWith(one + '/')
}

function memoizedAncestors(byId) {
  const cache = new Map()

  return function ancestorsOf(id) {
    const cached = cache.get(id)
    if (cached) return cached

    const seen = new Set()
    cache.set(id, seen)
    const stack = [...(byId.get(id)?.dependsOn ?? [])]

    while (stack.length > 0) {
      const next = stack.pop()
      if (seen.has(next)) continue
      seen.add(next)
      stack.push(...(byId.get(next)?.dependsOn ?? []))
    }

    return seen
  }
}

function findCycle(parts, byId) {
  const state = new Map()
  const stack = []

  function visit(id) {
    if (state.get(id) === 'done') return null
    if (state.get(id) === 'visiting') {
      const start = stack.indexOf(id)
      return [...stack.slice(start), id]
    }

    state.set(id, 'visiting')
    stack.push(id)

    for (const dependency of byId.get(id)?.dependsOn ?? []) {
      const cycle = visit(dependency)
      if (cycle) return cycle
    }

    stack.pop()
    state.set(id, 'done')
    return null
  }

  for (const part of parts) {
    const cycle = visit(part.id)
    if (cycle) return cycle
  }
  return null
}

