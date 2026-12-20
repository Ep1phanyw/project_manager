/**
 * 执行检查并给判定。
 *
 * 这里只认「检查定义 + 执行结果」：命令检查比退出码与输出正则，产物检查比
 * 文件与内容正则，判断型不执行、留给用户。它不知道项目、不知道 store，
 * 执行器与读文件都由创建时注入，所以判定规则可以直接喂数据测。
 */

import { claimsOf } from './documents.js'
import { tail } from './exec.js'

/** 旧记录没有存下当时的检查声明：展示时明说，不拿当前声明去补。 */
export const OLD_SNAPSHOT_TEXT = '旧记录未保存检查声明'

/**
 * 把一条检查定义里的声明抄成「当时的快照」。
 *
 * 快照只认声明原文：命令 / 产物是 proves + notProves，判断型是 lookFor。
 * 它由插件在验收 / 收尾时从已批准的定义上取，不取自子对话回报，
 * 之后改声明也不会回头改动已经写下的快照。
 */
export function snapshotOf(check) {
  if (check?.kind === 'judgement') {
    return { kind: 'judgement', lookFor: String(check.lookFor ?? '') }
  }
  return {
    kind: 'machine',
    proves: String(check?.proves ?? ''),
    notProves: String(check?.notProves ?? ''),
  }
}

/** 快照对应的声明行；旧记录没有快照时给「旧记录未保存检查声明」，不冒充当前声明。 */
function snapshotClaims(snapshot) {
  if (!snapshot) {
    return [{ key: 'snapshot', label: '检查声明', text: OLD_SNAPSHOT_TEXT, missing: true }]
  }
  return claimsOf(snapshot)
}

/**
 * 一条检查结果给所有展示面的唯一形状：状态、面板、确认卡与 manager_verify 都读它。
 *
 * 通过时说清「证明了什么 / 没证明什么」；不通过时把那两句改说成「当时打算证明什么」，
 * 并明说本次没有证明它；判断型只提示「请你看什么」，不冒充机械通过。
 * 声明原文一字不改，旧记录没有快照就标旧记录。
 */
export function checkResultView(result) {
  const judged = result?.judged === true || result?.snapshot?.kind === 'judgement'
  const ok = result?.ok === true
  const oldSnapshot = !result?.snapshot

  let claims = snapshotClaims(result?.snapshot)
  // 快照存在、但当时那条检查本身没有声明（旧检查在补齐前被验过一次）：
  // 照旧把缺声明标出来，不能说「这次通过证明了什么」。
  const claimsMissing = claims.some((claim) => claim.missing === true)
  if (!judged && !ok && !oldSnapshot) {
    // 未通过时不能把「证明了什么」摆成已成立：标签换成「当时打算证明什么」，原文照登。
    claims = claims.map((claim) =>
      claim.key === 'proves' ? { ...claim, label: '当时打算证明什么' } : claim,
    )
  }

  let note
  if (oldSnapshot) {
    note = '旧记录没有保存当时的检查声明，不能用当前声明补写或回填。'
  } else if (claimsMissing) {
    note = judged
      ? '这条判断型当时没写明请你看什么（旧检查），不能当成机械通过。'
      : ok
        ? '这次检查当时没有声明证明范围（旧检查）：即使通过也不能说明它证明了什么。'
        : '本次未通过，因此没有证明它；而且这条旧检查当时没有声明证明范围。'
  } else if (judged) {
    note = '判断型：下面只写请你看什么，不算机械通过。'
  } else if (ok) {
    note = '本次通过：检查证明的是下面写明的范围。'
  } else {
    note = '本次未通过，因此没有证明它：下面保留当时打算证明什么、不证明什么。'
  }

  return {
    id: result?.id ?? '',
    ok,
    judged,
    state: judged ? 'judged' : ok ? 'passed' : 'failed',
    stateLabel: judged ? '待你确认' : ok ? '通过' : '不通过',
    oldSnapshot,
    claims,
    note,
    detail: String(result?.detail ?? ''),
  }
}

/**
 * 收尾验收里整体核对的结果视图：命令、退出码、当时的声明快照。
 * 它不占 AC 编号 —— 展示成「整体核对」一条，不冒充任何 AC 检查。
 */
export function overallResultView(overall) {
  if (!overall || !overall.command) return null
  const ok = overall.ok === true
  const view = checkResultView({
    id: '整体核对',
    ok,
    judged: false,
    detail: `命令 ${overall.command} → 退出码 ${overall.code}（${ok ? '通过' : '不通过'}）`,
    snapshot: overall.snapshot ?? null,
  })
  return { ...view, command: overall.command, code: overall.code }
}

/**
 * 输出里明说「零个用例通过」的常见写法。命中就说明这次检查什么都没验，
 * 退出码再漂亮也不算数。
 */
const NO_TESTS = [
  /^#\s*pass\s+0\s*$/im, // node:test 的 TAP
  /\b0\s+passing\b/i, // jest
  /\b0\s+passed\b/i, // pytest / mocha 的零通过
  /\bno\s+tests?\s+(to\s+run|found|ran)\b/i,
]

export function createChecks({ runCommand = null, readFile = null } = {}) {
  /**
   * 把一组标准上的检查跑一遍。跑不了（缺执行器）要说清楚，
   * 不能悄悄变成「通过」或「不通过」。
   */
  function run(covered, label) {
    if (covered.length === 0) {
      return { problem: `${label} 没有覆盖任何验收标准，没有什么可验收的` }
    }

    const needsCommand = covered.some((item) => item.check.kind === 'command')
    if (needsCommand && typeof runCommand !== 'function') {
      return { problem: '验收要执行命令检查，但插件没有拿到命令执行器' }
    }

    const needsFile = covered.some((item) => item.check.kind === 'artifact')
    if (needsFile && typeof readFile !== 'function') {
      return { problem: '验收要检查产物，但插件没有拿到读文件的通道' }
    }

    const results = covered.map((criterion) => one(criterion))

    return {
      checks: results,
      failures: results.filter((item) => !item.ok),
      judgements: results.filter((item) => item.judged === true),
    }
  }

  function one(criterion) {
    const { check } = criterion

    if (check.kind === 'judgement') {
      return {
        id: criterion.id,
        ok: true,
        judged: true,
        detail: '判断型：留给你亲眼判断',
        snapshot: snapshotOf(check),
      }
    }

    if (check.kind === 'command') return judgeCommand(criterion)

    return judgeArtifact(criterion)
  }

  function judgeCommand(criterion) {
    const { check } = criterion
    const result = runCommand(check.command)
    const code = Number(result?.code ?? 1)
    const output = String(result?.output ?? '')
    const codeOk = code === check.expectExit
    const patternOk = !check.output || new RegExp(check.output).test(output)

    // 绿了但什么都没跑：空输出（且没声明允许），或者输出自己写着零个用例。
    const emptyOutput = output.trim().length === 0 && check.allowEmptyOutput !== true
    const zeroTests = NO_TESTS.find((pattern) => pattern.test(output))

    const ok = codeOk && patternOk && !emptyOutput && !zeroTests

    const notes = []
    if (!patternOk) notes.push('输出没匹配')
    if (emptyOutput) notes.push('输出为空，也没有声明允许空输出')
    if (zeroTests) notes.push('输出显示零个用例通过')
    if (codeOk && zeroTests) notes.push('退出码不能说明它验过什么')

    const detail = [
      `命令 ${check.command} → 退出码 ${code}（期望 ${check.expectExit}）${
        notes.length > 0 ? `，${notes.join('；')}` : ''
      }`,
      output.trim() ? `输出：${tail(output, 12).join('\n')}` : '输出：（空）',
    ].join('\n')

    // 原始输出不落盘进记录，交给调用方决定要不要另存 —— 记录里只留尾巴。
    // 声明快照与判定一起回来：之后写进记录的是这一刻的声明原文。
    return { id: criterion.id, ok, detail, raw: output, snapshot: snapshotOf(check) }
  }

  function judgeArtifact(criterion) {
    const { check } = criterion
    const content = readFile(check.path)
    const exists = content !== null && content !== undefined
    const patternOk = !check.match || new RegExp(check.match).test(String(content ?? ''))
    const ok = exists && patternOk

    const detail = `产物 ${check.path} → ${exists ? '在' : '不在'}${
      check.match ? `，内容匹配${patternOk ? '通过' : '没通过'}` : ''
    }`

    return { id: criterion.id, ok, detail, snapshot: snapshotOf(check) }
  }

  return { run }
}
