/**
 * 测试用的验收标准构造器。
 *
 * 每条验收标准都必须说明怎么核对。大批测试只关心流程、不关心核对方式，
 * 所以统一给它们一个「判断型」检查 —— 那是唯一不依赖执行环境的检查。
 */
export function judged(texts) {
  return texts.map((text) => ({
    text,
    check: { kind: 'judgement', lookFor: `请用户亲眼确认「${text}」是否成立` },
  }))
}

/**
 * 大多数流程测试不关心「怎么核对」，只关心「验收能不能过」。
 * 给它们一条命令检查，配一个假的执行器，验收就是机械可过的。
 */
export function checked(texts) {
  return texts.map((text) => ({
    text,
    check: {
      kind: 'command',
      command: 'check',
      expectExit: 0,
      allowEmptyOutput: true,
      proves: '命令 check 的退出码是 0（本次假执行器固定通过）',
      notProves: '没有覆盖命令 check 之外的其它行为',
    },
  }))
}

/** 假的命令执行器：默认全过；给一组命令名，它们就返回非零。 */
export function fakeCommands(failing = []) {
  const failingCommands = new Set(failing)
  return (command) => ({
    code: failingCommands.has(command) ? 1 : 0,
    output: failingCommands.has(command) ? `${command} 失败` : `${command} 通过`,
  })
}

export function commandCheck(text, command, extra = {}) {
  return {
    text,
    check: {
      kind: 'command',
      command,
      proves: `命令 ${command} 跑过且退出码符合预期`,
      notProves: '没有覆盖这条命令之外的其它行为',
      ...extra,
    },
  }
}

export function artifactCheck(text, path, extra = {}) {
  return {
    text,
    check: {
      kind: 'artifact',
      path,
      proves: `产物 ${path} 存在且内容匹配`,
      notProves: '没有覆盖产物之外的运行行为',
      ...extra,
    },
  }
}

/**
 * 项目级整体核对：与普通命令检查同形 —— 命令 + 「证明了什么」「没证明什么」。
 * 默认命令是 `check`，配合假命令执行器（退出码 0）就能过。
 */
export function overallCheck(command = 'check', extra = {}) {
  return {
    kind: 'command',
    command,
    proves: `命令 ${command} 跑过且退出码为 0`,
    notProves: '没有覆盖这条整体核对之外的其它行为',
    ...extra,
  }
}

/** 默认整体核对：多数流程测试对内容不敏感，只要声明写全、默认能过。 */
export const OVERALL = overallCheck()
