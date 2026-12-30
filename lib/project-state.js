/**
 * ProjectState —— 本插件唯一的行为接缝：项目的状态机与校验器。
 *
 * 它不碰 DSH，也不知道文件怎么存：状态怎么读写由注入的 store 决定，
 * 跑子对话由注入的 runChild 决定。测试里两者都是假件。
 */

import { tail } from './exec.js'
import { createScheduler } from './scheduler.js'
import { createMigration } from './migrate.js'
import { createChecks, snapshotOf } from './checks.js'
import { createRecordWriter } from './record-writer.js'
import { createCommit } from './commit.js'
import {
  approvalPatch,
  brokenContractPaths,
  criteriaPatch,
  hashContract,
  refreshCheckApprovals,
  registrationPatch,
} from './criteria.js'
import { latestRecord, waitingOf } from './decision.js'
import {
  FORMAT_VERSION,
  HEADING_LINE,
  checkAcceptance,
  checkContract,
  checkVerify,
  describeCheck,
  missingClaimsProblem,
  missingOverallClaims,
  normalizeAcceptance,
  normalizeContract,
  normalizeVerify,
  renderAcceptance,
  renderAcceptanceRun,
  renderPlan,
  renderProject,
} from './documents.js'
import {
  EVIDENCE_TYPES,
  fingerprint,
  normalizeParts,
  pathsOverlap,
  validatePlan,
} from './plan-rules.js'
// 读状态辅助在 read-state.js；回报与理由的规则在 report-rules.js。
import {
  BLOCK_CONDITIONS,
  BLOCK_CONDITION_VALUES,
  CONDITION_LABELS,
  INTERFACE_CHANGE_PREFIX,
  INTERFACE_DRAFT_PREFIX,
  checkReason,
  checkReport,
  repeatFailureReason,
  summaryOf,
} from './report-rules.js'
import {
  acceptanceProblem,
  approvalProblem,
  createReader,
  planProblem,
  plannedProblem,
  recordsProblem,
} from './read-state.js'
import { ACCEPTANCE_ID, PHASE } from './phases.js'
import { checkName, listOf, reasonOf, slugOf, trimmedText } from './text.js'

export { EVIDENCE_TYPES }


import {
  DERIVED_STATUS,
  RECORD_STATUS,
  REVIEW_AXES,
  hasReview,
  isVerdictStatus,
  normalizeReview,
  renderRecords,
} from './records.js'

const PHASE_LINE = /^\s*阶段[：:]/




export function createProjectState({
  store,
  now = () => Date.now(),
  commandName = 'manager',
  runChild,
  hasOrigin = () => true,
  contextFiles = () => [],
  snapshot = null,
  evidenceTypes = EVIDENCE_TYPES,
  strayCheck = null,
  dirtyPaths = null,
  // 派分前 HEAD 的 SHA：子对话拿它当固定点，用 `git diff <base> -- <声明文件>` 对照改动。
  headCommit = null,
  runVerify = null,
  runCommand = null,
  readFile = null,
  processId = String(process.pid),
  maxParallel = undefined,
  capacity = null,
  fileHash = null,
  writeLog = null,
  preRun = true,
}) {
  // 注入项在入口处就检查：漏传时直接在这里说清楚，而不是等到某个分支里炸。
  if (!store) throw new Error('createProjectState: 缺少 store')
  if (typeof now !== 'function') throw new Error('createProjectState: now 必须是函数')
  if (typeof hasOrigin !== 'function') throw new Error('createProjectState: hasOrigin 必须是函数')
  if (typeof contextFiles !== 'function') {
    throw new Error('createProjectState: contextFiles 必须是函数')
  }

  // 调度的三件事（上限、可派部分、在飞占位）都在这里，不进状态机。
  const scheduler = createScheduler({ maxParallel, capacity })

  // 检查怎么跑、怎么判，归 checks.js；这里只把执行器交出去。
  const checkRunner = createChecks({ runCommand, readFile })

  // 记录写入要串行、且写前重读 —— 并发的事归 record-writer.js。
  // 读一个项目的状态只需要 store 与几个配置项：读路径不经过下面这些动作注入。
  const reader = createReader({ store, commandName, processId, evidenceTypes })

  const recordWriter = createRecordWriter({ store, reasonOf })

  // 落盘只走这一条缝：写哪几份由调用点决定，渲染、顺序与 key 的合法性在这儿管。
  const commit = createCommit({
    store,
    render: {
      parts: renderRecords,
      plan: renderPlan,
      acceptance: renderAcceptance,
      acceptanceRun: renderAcceptanceRun,
      project: renderProject,
    },
  })

  // 迁移自己一套流程：解析、备份、改写。它不知道状态机，依赖都从这儿注进去。
  const migration = createMigration({
    store,
    formatVersion: FORMAT_VERSION,
    phases: {
      planning: PHASE.planning,
      awaitingApproval: PHASE.awaitingApproval,
      executing: PHASE.executing,
    },
    evidenceTypes,
    stamp,
    resolve: (requested) => reader.resolveProject(requested),
    reasonOf,
  })

  function startProject(input) {
    const name = trimmedText(input?.name)
    const goal = trimmedText(input?.goal)
    const acceptance = normalizeAcceptance(input?.acceptance)
    const verifyInput = input?.verify
    const contract = normalizeContract(input?.protectedFiles)

    const problem =
      checkName(name) ||
      checkGoal(goal) ||
      checkAcceptance(acceptance) ||
      checkVerify(verifyInput) ||
      checkContract(contract)
    if (problem) return { ok: false, problem }

    // 校验通过后再归一化：不合法声明不该被 trim 掉之后悄悄放行。
    const verify = normalizeVerify(verifyInput)
    const slug = slugOf(name)
    try {
      if (store.read(slug) !== null) return { ok: false, problem: `项目「${slug}」已存在` }
      commit.save(slug, {
        project: {
          name,
          goal,
          phase: PHASE.planning,
          approvals: [],
          verify,
          // 编号即身份：从现在起，这些标准编号只会被标记退役，不会被复用。
          ...registrationPatch(acceptance),
          // 契约文件的指纹在批准时才算；现在只登记「哪些文件是验收依据」。
          contract: contract.map((path) => ({ path, hash: '' })),
        },
        acceptance,
      })
    } catch (error) {
      return { ok: false, problem: `写不了项目状态：${reasonOf(error)}` }
    }

    return { ok: true, slug }
  }

  /**
   * 提交计划。已批准的计划可以被改 —— 但那一次改动会记进审批历史，
   * 并把项目退回待批准，所以「改过之后没人再看一眼就继续跑」不会发生。
   */
  function submitPlan(input) {
    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded

    const recordsIssue = recordsProblem(project)
    if (recordsIssue) return { ok: false, problem: recordsIssue }

    const parts = normalizeParts(input?.parts)
    const problem = validatePlan({
      parts,
      hasOrigin,
      slug: project.slug,
      evidenceTypes,
      acceptance: project.acceptance,
      contract: project.contract,
    })
    if (problem) return { ok: false, problem }

    // 只在「新计划里还在」的部分上拦：删掉一个阻塞的部分是允许的，
    // 否则阻塞会把整份计划锁死，连拆错的部分都删不掉。
    const keptIds = new Set(parts.map((part) => part.id))
    for (const candidate of project.parts) {
      if (!keptIds.has(candidate.id)) continue

      const latest = latestRecord(project.records, candidate.id)
      if (latest?.status === RECORD_STATUS.blocked) {
        return {
          ok: false,
          problem: `部分 ${candidate.id} 还处于阻塞：先处理阻塞报告，改计划不能替用户裁决`,
        }
      }
      // 旧待确认材料已因检查 / 声明改过并重批而作废的部分不算「在等你确认」：
      // 它已经回到需重验，改计划不必先假装确认或打回一份作废的材料。
      if (
        latest?.status === RECORD_STATUS.needsUserVerification &&
        !(project.stalePending ?? []).includes(candidate.id)
      ) {
        return {
          ok: false,
          problem: `部分 ${candidate.id} 在等你确认：先确认或打回，改计划不能跳过它`,
        }
      }
      // 在跑的也不能改：改计划会把它的在飞记录一起丢掉，回来时就对不上新定义了。
      if (latest?.status === RECORD_STATUS.running) {
        return {
          ok: false,
          problem: `部分 ${candidate.id} 还在跑（或上一次断在半路）：等它回报，或者先 /${commandName} resolve <说明> 解除`,
        }
      }
    }

    // 增量改计划：定义没动的部分保留它的记录，否则加一个部分就要
    // 把前面几十个已验收的重新验一遍。
    const previous = new Map(project.parts.map((part) => [part.id, part]))
    const unchanged = parts.filter((part) => {
      const before = previous.get(part.id)
      return before !== undefined && fingerprint(before) === fingerprint(part)
    })
    const unchangedIds = new Set(unchanged.map((part) => part.id))
    const kept = project.records.filter((record) => unchangedIds.has(record.partId))

    // 整体核对待重批时读到的阶段已经是「待批准」，但旧计划确实批准过；
    // 重新提交一份计划同样算改计划，历史里要留一条「更新」。
    const revised =
      project.verifyPending === true ||
      project.phase === PHASE.executing ||
      project.phase === PHASE.acceptance
    const approvals = revised
      ? [...project.approvals, { at: stamp(), kind: 'revised', note: '' }]
      : project.approvals

    try {
      commit.save(project.slug, {
        plan: parts,
        // 定义变过的部分，旧记录不再对应新的活，必须丢掉 —— 否则一条旧的
        // 「验收通过」会冒充新计划的完成。定义没变的原样保留。
        parts: kept,
        // 计划变了，收尾验收就得重来：它验的是上一版计划。
        acceptanceRun: [],
        project: { ...project, phase: PHASE.awaitingApproval, approvals },
      })
    } catch (error) {
      return { ok: false, problem: `写不了计划：${reasonOf(error)}` }
    }

    return {
      ok: true,
      count: parts.length,
      revised,
      kept: unchanged.length,
      dropped: parts.length - unchanged.length,
    }
  }

  /** 批准与驳回只认 user：模型没有通往这里的工具，这一层是第二道锁。 */
  function approvePlan(input) {
    return recordDecision(input, 'approved')
  }

  function rejectPlan(input) {
    return recordDecision(input, 'rejected')
  }

  function recordDecision(input, kind) {
    const notUser = userOnly(input, '批准或驳回计划')
    if (notUser) return { ok: false, problem: notUser }

    const note = trimmedText(input?.reason)
    if (kind === 'rejected') {
      const problem = checkReason(note, '驳回')
      if (problem) return { ok: false, problem }
    } else if (/[\r\n]/.test(note)) {
      return { ok: false, problem: '理由不能包含换行：那会把审批记录写坏' }
    }

    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded

    const recordsIssue = recordsProblem(project)
    if (recordsIssue) return { ok: false, problem: recordsIssue }
    if (project.approvalProblem) {
      return { ok: false, problem: `审批记录读不懂，不敢动：${project.approvalProblem}` }
    }
    if (project.phase === PHASE.planning && project.parts.length === 0) {
      return { ok: false, problem: '还没有计划；先提交一份计划' }
    }

    if (kind === 'approved') {
      // 旧项目还缺 AC 检查声明：不管是首次批准、修订后重批还是整体核对重批，
      // 都先点名缺哪几条、下一步该走哪条批准路径；拒绝时一字不写。
      const criteriaClaimsGate = missingClaimsGate(project)
      if (criteriaClaimsGate) return { ok: false, problem: criteriaClaimsGate }
      // 整体核对缺声明（旧项目）：批准 / 重新批准前先补齐，并点名缺哪几项。
      const claimsGate = verifyClaimsGate(project)
      if (claimsGate) return { ok: false, problem: claimsGate }
      if (project.approved && project.phase === PHASE.executing) {
        return { ok: false, problem: '计划已经批准过了' }
      }
      if (project.phase !== PHASE.awaitingApproval) {
        return { ok: false, problem: '计划还没到待批准；先重新提交一份计划' }
      }
      if (project.planProblem) {
        return { ok: false, problem: `计划读不出来，不能批准：${project.planProblem}` }
      }

      const problem = validatePlan({
        parts: project.parts,
        hasOrigin,
        slug: project.slug,
        evidenceTypes,
        acceptance: project.acceptance,
        contract: project.contract,
      })
      if (problem) return { ok: false, problem: `计划不合法，不能批准：${problem}` }
    } else if (project.phase !== PHASE.awaitingApproval && project.phase !== PHASE.executing) {
      return { ok: false, problem: '现在没有可以驳回的计划' }
    }

    const approvals = [...project.approvals, { at: stamp(), kind, note }]
    const phase = kind === 'approved' ? PHASE.executing : PHASE.planning

    // 整体核对改过、批准失效时，这次批准只重钉整体核对（不要求重交计划）。
    const reapproveVerify = kind === 'approved' && project.verifyPending === true

    // 批准 = 把当前这份验收标准整个收下：内容指纹、编号登记、每条检查的指纹、
    // 契约文件指纹，四件事一起做（见 lib/criteria.js）。打回则原样保留旧值。
    // 只重批整体核对时只动 verifyApproval：AC 检查的批准与「需重验」时间原样保留。
    let taken = {}
    if (kind === 'approved') {
      const applied = approvalPatch({
        project,
        acceptance: project.acceptance,
        at: stamp(),
        fileHash,
        reapproveVerify,
      })
      if (applied.problem) return { ok: false, problem: applied.problem }
      taken = applied.patch
    }

    const acceptanceHash = taken.acceptanceHash ?? project.acceptanceHash
    const checkApprovals = taken.checkApprovals ?? project.checkApprovals
    const contract = taken.contract ?? project.contract
    const acceptanceIds = taken.acceptanceIds ?? project.acceptanceIds
    // 批准补丁里显式给了 verifyApproval（含 null）就以它为准：删掉整体核对后重新批准要能清旧记录。
    const verifyApproval = Object.hasOwn(taken, 'verifyApproval')
      ? taken.verifyApproval
      : project.verifyApproval

    // 批准时把命令检查先跑一遍：现在就已经绿的检查，多半没在测你要做的事。
    let preRunGreen = []
    if (kind === 'approved' && preRun !== false && !reapproveVerify) {
      const commandCriteria = project.acceptance.filter((item) => item.check.kind === 'command')
      if (commandCriteria.length > 0) {
        const observed = checkRunner.run(commandCriteria, '预跑')
        if (!observed.problem) {
          const green = new Set(observed.checks.filter((item) => item.ok).map((item) => item.id))
          preRunGreen = commandCriteria
            .filter((item) => green.has(item.id))
            .map((item) => `${item.id}「${item.text}」`)
        }
      }
    }

    try {
      commit.save(project.slug, {
        project: {
          ...project,
          phase,
          approvals,
          acceptanceHash,
          contract,
          checkApprovals,
          acceptanceIds,
          verifyApproval,
        },
      })
    } catch (error) {
      return { ok: false, problem: `写不了项目状态：${reasonOf(error)}` }
    }

    return {
      ok: true,
      ...(reapproveVerify ? { verifyReapproved: true } : {}),
      ...(preRunGreen.length > 0 ? { preRunGreen } : {}),
    }
  }

  /**
   * 取下一个可派分的部分。
   *
   * 闸门不信任 `阶段：` 这一行 —— 它是普通 markdown，谁都改得了 ——
   * 而是要求审批历史里最后一条确实是「批准」。手改阶段行骗不过这里。
   */
  function nextPart(input) {
    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded

    // 与派分入口共用同一道闸门，这里只额外管「先验收候选」与「停下等用户」。
    const gateProblem = dispatchGate(project)
    if (gateProblem) return { ok: false, problem: gateProblem }

    const latest = new Map()
    for (const record of project.records) latest.set(record.partId, record)


    // 有部分在等用户时先停下：再派一次只会把同一个结果重跑一遍。
    const waiting = waitingOf(project)
    const waitingStatus = new Map(waiting.blocked.map((item) => [item.partId, item.status]))
    for (const part of waiting.pending) waitingStatus.set(part.id, RECORD_STATUS.needsUserVerification)
    const waitingPart = project.parts.find((candidate) => waitingStatus.has(candidate.id))
    if (waitingPart) {
      const why =
        waitingStatus.get(waitingPart.id) === RECORD_STATUS.blocked ? '报了阻塞' : '等你确认'
      return { ok: false, problem: `部分 ${waitingPart.id}「${waitingPart.title}」${why}，先处理它` }
    }

    // 子对话说完成只是候选，主对话验收之后才算完 —— 验收没过就不许往后派。
    const pending = project.parts.find(
      (candidate) => latest.get(candidate.id)?.status === RECORD_STATUS.done,
    )
    if (pending) {
      return {
        ok: false,
        problem: `部分 ${pending.id}「${pending.title}」有候选完成回报，先验收它`,
      }
    }

    const completed = project.verified

    if (project.allDone) {
      return { ok: false, problem: '项目已经全部完成：所有部分都验收通过，没有可派分的部分了' }
    }
    const pendingCriteria = project.pendingCriteria ?? []
    const blocked = (candidate) =>
      pendingCriteria.length > 0 && candidate.covers.some((cover) => pendingCriteria.includes(cover))

    const part = project.parts.find(
      (candidate) =>
        !completed.has(candidate.id) &&
        !blocked(candidate) &&
        candidate.dependsOn.every((dependency) => completed.has(dependency)),
    )
    if (!part) {
      const waitingOnApproval = project.parts.find(
        (candidate) => !completed.has(candidate.id) && blocked(candidate),
      )
      if (waitingOnApproval) {
        return {
          ok: false,
          problem: `这些标准的检查还没批准：${pendingCriteria.join('、')} —— 用 /${commandName} approve-criteria 批准之后才能派`,
        }
      }
      return { ok: false, problem: '没有可派分的部分：剩下的都被未完成的部分挡着' }
    }

    return { ok: true, project, part }
  }

  /**
   * 派分下一个部分：起一个子对话，把它交回的回报记下来。
   *
   * 子对话失败、抛异常、回报不合规，都不算项目崩了 —— 这个部分记为可重试。
   */
  async function dispatchNext(input) {
    const gate = nextPart(input)
    if (!gate.ok) return gate

    if (typeof runChild !== 'function') {
      return { ok: false, problem: '没有接上跑子对话的能力，派分不了' }
    }

    return runPart(gate.project, gate.part, input)
  }

  /**
   * 并行派分：把「互不依赖、文件集不相交」的部分一次派出去，等它们都回来。
   *
   * 能派几个由三方决定：配置的上限、平台报的剩余名额、以及计划本身有多少
   * 个可以同时动的部分。验收仍然一次一个，那是 verifyPart 的事。
   */
  async function dispatchAll(input) {
    const gate = readyGate(input)
    if (!gate.ok) return gate
    if (typeof runChild !== 'function') {
      return { ok: false, problem: '没有接上跑子对话的能力，派分不了' }
    }

    const { project } = gate
    const limit = scheduler.limit()
    if (limit === 0) {
      return { ok: false, problem: '平台的子对话名额已经用完了：等一个回来再派' }
    }

    const candidates = scheduler.ready(project.parts, {
      verified: project.verified,
      partStatus: project.partStatus,
      overlaps: pathsOverlap,
      skipParts: new Set(
        (project.pendingCriteria ?? []).flatMap((cover) =>
          project.parts.filter((part) => part.covers.includes(cover)).map((part) => part.id),
        ),
      ),
      size: limit,
    })

    if (candidates.length === 0) return { ok: false, problem: '没有可以派分的部分了' }

    // 谁先回来谁先进结果：验收要按完成顺序做，别按计划顺序排队。
    const completed = []
    await Promise.all(
      candidates.map((part) =>
        runPart(project, part, { ...input, concurrent: candidates.length > 1 }).then((result) => {
          completed.push(result)
          return result
        }),
      ),
    )

    // 一个都没派成：整次算失败，理由用第一条 —— 别让模型以为派了。
    if (completed.every((result) => !result.ok)) {
      return { ok: false, problem: completed[0]?.problem ?? '派分失败', retryable: true }
    }

    return {
      ok: true,
      count: candidates.length,
      limit,
      parts: candidates.map((part) => part.id),
      // results 按完成顺序给：先回来的先验收。
      results: completed,
      failed: completed.filter((result) => !result.ok).length,
    }
  }

  /** 派分入口的共用闸门：为什么现在不能开工。空串表示可以。 */
  function dispatchGate(project) {
    // 顺序有意与其余四处不同：验收标准与契约先于批准 —— 证据不可信的时候先别派新活，
    // 派了也只能靠坏掉的证据收工。
    const problem = firstProblem(project, [
      'records',
      'approval',
      'plan',
      'acceptance',
      'contract',
      'planned',
      // 整体核对改过之后，当前计划批准失效：先重新批准才能派新活。
      // 只是旧整体核对缺声明时这里不拦 —— 旧项目已批准的计划照常可以派分。
      'overall',
    ])
    if (problem) return problem

    if (project.phase === PHASE.acceptance) {
      return '所有部分都验收通过了。下一步不是派分，而是真的跑一遍项目验收标准，用 manager_accept 记录结果，等用户点头。'
    }
    if (!stageUsable(project)) {
      return `计划尚未批准；先用 /${commandName} approve 批准`
    }

    const [inFlight] = waitingOf(project).inFlight
    if (inFlight) {
      const interrupted = inFlight.status === DERIVED_STATUS.interrupted
      return interrupted
        ? `部分 ${inFlight.partId}「${inFlight.title}」上一次派分断在半路：用 /${commandName} resolve [说明] 解除之后再派`
        : `部分 ${inFlight.partId}「${inFlight.title}」正在派分中：等它回报`
    }

    return ''
  }

  /** 派分前置检查：阶段、批准、没有在飞。 */
  function readyGate(input) {
    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded
    const problem = dispatchGate(project)
    if (problem) return { ok: false, problem }

    return { ok: true, project }
  }

  /**
   * 结算写不回去时的说法。
   *
   * 盘上那条「在飞」还在，而这个进程自己写的在飞不会被判成「中断」——
   * 所以必须把出口指出来，否则项目就卡在「正在派分中」里没有路可走。
   */
  function settleProblem(part, written) {
    return `部分 ${part.id} 的结果没能落盘（${written.problem}）：盘上还留着一条「在飞」，用 /${commandName} resolve <说明> 解除之后再重派`
  }

  /**
   * 一次派分的完整过程：写台账、起子对话、落结果。
   * 串行与并行共用这一段，台账写入走队列，避免两个并发的派分互相覆盖。
   */
  async function runPart(project, part, input) {
    // 读闸门挡不住「两次派分同时通过检查」：这里同步占位，占了才开跑。
    if (!scheduler.begin(part.id)) {
      return { ok: false, part, problem: `部分 ${part.id} 正在派分中：等它回报` }
    }

    try {
      return await dispatchOne(project, part, input)
    } finally {
      scheduler.end(part.id)
    }
  }

  async function dispatchOne(project, part, input) {
    // 轮次只数「派分结果」：验收结论之外的一律算一次派分。
    // 用「排除裁决」而不是白名单 —— 以后新增派分状态不会因为漏加而悄悄少数。
    const attempt =
      project.records.filter(
        (record) => record.partId === part.id && !isVerdictStatus(record.status),
      ).length + 1
    const at = stamp()

    // 派分前先记下「此刻工作区里已经脏了」的路径：越界只能报**这一部分造成的**改动，
    // 不能把用户本来就有的未提交改动算到它头上。拿不到（不是 git 仓库）时是 null，
    // 那时越界检查本来也查不了，两条路在那边合流。
    const baseline = typeof dirtyPaths === 'function' ? dirtyPaths() : null

    // 固定点：派分前的 HEAD。子对话拿它 diff 自己的改动；拿不到就是 null，
    // 提示词里会如实说「查不了 diff」—— 那不等于没审查。
    const baseCommit = typeof headCommit === 'function' ? headCommit() : null

    const prompt = buildPrompt({
      project,
      part,
      attempt,
      contextFiles: contextFiles(),
      baseCommit,
      dirty: baseline,
    })

    // 派分之前先把「在飞」写进台账：这一个部分从此不能被再派一次。
    // 进程中途断掉时，这条记录就留在盘上 —— 那正是「中断」的证据。
    const started = await recordWriter.append(project.slug, {
      partId: part.id,
      attempt,
      at,
      status: RECORD_STATUS.running,
      summary: '',
      evidence: [],
      checks: [],
      sessionId: '',
      pid: processId,
    })
    if (started.problem) return { ok: false, problem: started.problem }

    let outcome
    try {
      outcome = await runChild({ part, project, attempt, prompt, signal: input?.signal })
    } catch (error) {
      outcome = { ok: false, problem: reasonOf(error) }
    }

    const settle = (status, summary, extra = {}) =>
      recordWriter.replaceInFlight(project.slug, part.id, attempt, {
        partId: part.id,
        attempt,
        at,
        status,
        summary,
        evidence: [],
        sessionId: '',
        blockedReason: '',
        ...extra,
      })

    if (!outcome || outcome.ok !== true) {
      const problem = outcome?.problem ?? '子对话没有返回结果'
      const written = await settle(RECORD_STATUS.failed, problem)
      if (written.problem) return { ok: false, part, problem: settleProblem(part, written) }
      return { ok: false, part, problem: `部分 ${part.id} 的子对话失败了：${problem}`, retryable: true }
    }

    const report = outcome.report
    const problem = checkReport(report, part, project)
    if (problem) {
      const written = await settle(RECORD_STATUS.invalid, `回报不合规：${problem}`)
      if (written.problem) return { ok: false, part, problem: settleProblem(part, written) }
      return { ok: false, part, problem: `部分 ${part.id} 的回报不合规：${problem}`, retryable: true }
    }

    // 子对话说它只动了该动的文件 —— git 说了算。查不了时要如实记成「没查成」，
    // 不能记成「没越界」：那两种情况的结论不一样。
    let stray = []
    let strayUnchecked = false
    if (typeof strayCheck === 'function') {
      try {
        const checked = strayCheck(part, { baseline })
        if (Array.isArray(checked)) stray = checked
        else strayUnchecked = true
      } catch {
        strayUnchecked = true
      }
    }

    // 三段审查：done 时 checkReport 已经验过形状，这里只归一化后落盘。
    // 它不是证据，也不参与判定 —— 只让人在状态与面板里看见质量情况。
    const review = normalizeReview(report.review)

    const written = await settle(trimmedText(report.status), trimmedText(report.summary), {
      evidence: listOf(report.evidence),
      sessionId: trimmedText(outcome.sessionId) || trimmedText(report.sessionId),
      blockedReason: trimmedText(report.blockedReason),
      ...(hasReview(review) ? { review } : {}),
      stray,
      // 并行时同一个工作区里的改动互相交织，越界归属不可靠 —— 标明，别让人当真。
      strayUnreliable: input?.concurrent === true && stray.length > 0,
      strayUnchecked,
    })
    if (written.problem) return { ok: false, part, problem: settleProblem(part, written) }

    return { ok: true, part, attempt, report, stray, strayUnchecked }
  }

  /**
   * 验收一个部分。子对话说完成只是候选；这里由插件**亲自执行**这部分覆盖的
   * 每条标准上的检查，按执行结果给出结论：
   *
   * - 有检查没过 → 打回，并把未通过的明细写进记录；
   * - 全过但还覆盖着判断型标准 → 进「待确认」，由用户点头；
   * - 全过且没有判断型标准 → 通过。
   *
   * 主对话不再提交结论：它只能请求验收。旧的 `verdict` 参数在这里没有作用。
   */
  function verifyPart(input) {
    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded

    const problem = firstProblem(project, [
      'records',
      'overall',
      'stage',
      'acceptance',
      'contract',
      'missingClaims',
      'overallClaims',
    ])
    if (problem) return { ok: false, problem }

    const partId = trimmedText(input?.part)
    const part = project.parts.find((candidate) => candidate.id === partId)
    if (!part) return { ok: false, problem: `计划里没有部分「${partId || '未指定'}」` }

    // 别的部分还在跑的时候工作区是脏的：这时跑检查，结果说明不了什么。
    const { inFlight } = waitingOf(project)
    if (inFlight.length > 0) {
      return {
        ok: false,
        problem: `还有部分在跑（${inFlight
          .map((item) => item.partId)
          .join('、')}）：等工作区安静下来再验收，检查结果才可信`,
      }
    }

    const latest = project.records.filter((record) => record.partId === partId).pop()
    if (!latest) return { ok: false, problem: `部分 ${partId} 还没有子对话回报，没什么可验收的` }
    if (latest.status !== RECORD_STATUS.done) {
      return {
        ok: false,
        problem: `部分 ${partId} 最近一次回报是「${latest.status}」，不是候选完成；先重新派分`,
      }
    }
    if (latest.evidence.length === 0) {
      return { ok: false, problem: `部分 ${partId} 的回报没有证据，不能算完成` }
    }

    const pendingForPart = (project.pendingCriteria ?? []).filter((id) => part.covers.includes(id))
    if (pendingForPart.length > 0) {
      return {
        ok: false,
        problem: `部分 ${part.id} 覆盖的标准还没批准：${pendingForPart.join('、')} —— 用 /${commandName} approve-criteria 批准`,
      }
    }

    const reason = trimmedText(input?.reason)
    if (reason) {
      const reasonProblem = checkReason(reason, '验收')
      if (reasonProblem) return { ok: false, problem: reasonProblem }
    }

    const covered = project.acceptance.filter((item) => part.covers.includes(item.id))
    const observed = checkRunner.run(covered, `部分 ${part.id}`)
    if (observed.problem) return { ok: false, problem: observed.problem }
    archiveOutputs(project, observed.checks)

    const { checks, failures, judgements } = observed
    const outcome =
      failures.length > 0
        ? RECORD_STATUS.returned
        : judgements.length > 0
          ? RECORD_STATUS.needsUserVerification
          : RECORD_STATUS.accepted

    const summary = reason || summaryOf(outcome, { checks, failures, judgements })

    const records = [
      ...project.records,
      {
        partId,
        attempt: latest.attempt,
        at: stamp(),
        status: outcome,
        summary,
        evidence: latest.evidence,
        checks,
        sessionId: '',
        blockedReason: '',
      },
    ]

    // 同一部分连续两次因同一个原因验收失败，就直接判阻塞 —— 不用等谁来宣布。
    let blocked = false
    if (outcome === RECORD_STATUS.returned) {
      const repeat = repeatFailureReason(records, partId)
      if (repeat) {
        blocked = true
        records.push({
          partId,
          attempt: latest.attempt,
          at: stamp(),
          status: RECORD_STATUS.blocked,
          summary: `连续两次验收失败，原因都是「${repeat}」`,
          evidence: [],
          checks: [],
          sessionId: '',
          blockedReason: '同一个原因已经卡了两次：换个方向、补上缺的东西，或者调整验收标准',
        })
      }
    }

    const written = writeRecords(project, records)
    if (written) return { ok: false, problem: written }

    // 验收通过才打快照：留下一个能回去的点。快照失败不推翻验收 ——
    // 它只是回滚能力，不是完成条件。
    const frozen = outcome === RECORD_STATUS.accepted ? safeSnapshot(part) : null

    return {
      ok: true,
      part,
      verdict: outcome,
      checks,
      failures: failures.map((item) => item.id),
      ...(judgements.length > 0 ? { judgements: judgements.map((item) => item.id) } : {}),
      ...(blocked ? { blocked: true } : {}),
      ...(frozen ? { snapshot: frozen } : {}),
    }
  }

  function safeSnapshot(part) {
    if (typeof snapshot !== 'function') return null

    try {
      const result = snapshot({ slug: part.slug, part })
      return result && typeof result === 'object' ? result : { ok: false, problem: '快照没有返回结果' }
    } catch (error) {
      return { ok: false, problem: reasonOf(error) }
    }
  }

  /**
   * 模型请求阻塞。只承认 ADR-0001 的三种情形，别的一律拒；
   * 「连续两次同样失败」由插件自己数，模型说了不算。
   */
  function requestBlock(input) {
    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded

    const problem = firstProblem(project, ['records', 'stage', 'acceptance'])
    if (problem) return { ok: false, problem }

    const partId = trimmedText(input?.part)
    const part = project.parts.find((candidate) => candidate.id === partId)
    if (!part) return { ok: false, problem: `计划里没有部分「${partId || '未指定'}」` }

    const latest = latestRecord(project.records, partId)
    const cannotBlock = {
      [RECORD_STATUS.accepted]: '已经验收通过',
      [RECORD_STATUS.confirmed]: '已经由用户确认',
      [RECORD_STATUS.blocked]: '已经处于阻塞',
      [RECORD_STATUS.needsUserVerification]: '正在等用户确认',
    }
    if (latest !== undefined && Object.hasOwn(cannotBlock, latest.status)) {
      return { ok: false, problem: `部分 ${partId} ${cannotBlock[latest.status]}，不能再报阻塞` }
    }

    const condition = trimmedText(input?.condition)
    if (!BLOCK_CONDITION_VALUES.includes(condition)) {
      return {
        ok: false,
        problem: `阻塞情形「${condition || '未指定'}」不在允许的三种里：只接受 ${BLOCK_CONDITION_VALUES.join(' / ')}`,
      }
    }
    const label = CONDITION_LABELS[condition]

    const detail = trimmedText(input?.detail)
    if (!detail) {
      return { ok: false, problem: '请求阻塞要说清：缺什么、或者为什么现有验收标准做不到' }
    }
    if (/[\r\n]/.test(detail)) {
      return { ok: false, problem: '阻塞说明不能包含换行：那会把记录写坏' }
    }

    if (condition === BLOCK_CONDITIONS.repeatedFailure && !repeatFailureReason(project.records, partId)) {
      return { ok: false, problem: `部分 ${partId} 没有连续两次同样的验收失败，不构成这个情形` }
    }

    const written = writeRecords(project, [
      ...project.records,
      {
        partId,
        attempt: latest?.attempt ?? 1,
        at: stamp(),
        status: RECORD_STATUS.blocked,
        condition,
        summary: label,
        evidence: [],
        sessionId: '',
        blockedReason: detail,
      },
    ])
    if (written) return { ok: false, problem: written }

    return { ok: true, part }
  }

  /** 当前阻塞的部分，数据交给渲染层排版。 */
  function blockReport(input) {
    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded

    const recordsIssue = recordsProblem(project)
    if (recordsIssue) return { ok: false, problem: recordsIssue }
    const blocked = []

    for (const part of project.parts) {
      const history = project.records.filter((record) => record.partId === part.id)
      const latest = history[history.length - 1]
      if (latest?.status !== RECORD_STATUS.blocked) continue

      blocked.push({
        id: part.id,
        title: part.title,
        condition: Object.hasOwn(CONDITION_LABELS, latest.condition)
          ? CONDITION_LABELS[latest.condition]
          : latest.summary || '未说明',
        need: latest.blockedReason,
        history: history.map((record) => ({
          attempt: record.attempt,
          status: record.status,
          summary: record.summary,
        })),
      })
    }

    if (blocked.length === 0) return { ok: false, problem: '现在没有部分处于阻塞或中断' }
    return { ok: true, blocked }
  }

  /** 有些证据只能由用户亲眼判断：确认或打回都只认 user。 */
  function confirmPart(input) {
    return decideConfirmation(input, RECORD_STATUS.confirmed)
  }

  function declinePart(input) {
    return decideConfirmation(input, RECORD_STATUS.declined)
  }

  function decideConfirmation(input, kind) {
    const notUser = userOnly(input, '确认或打回这一部分')
    if (notUser) return { ok: false, problem: notUser }

    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded

    const problem = firstProblem(project, ['records', 'stage', 'acceptance', 'contract'])
    if (problem) return { ok: false, problem }

    // 确认只是点个头，没写说明就记一句默认的；打回必须说清差在哪。
    const reason =
      kind === RECORD_STATUS.confirmed && !trimmedText(input?.reason)
        ? '用户确认（未写说明）'
        : trimmedText(input?.reason)
    const reasonProblem = checkReason(reason, kind === RECORD_STATUS.confirmed ? '确认' : '打回')
    if (reasonProblem) return { ok: false, problem: reasonProblem }

    const wanted = trimmedText(input?.part)
    let part = null

    if (wanted) {
      part = project.parts.find((candidate) => candidate.id === wanted) ?? null
      if (!part) return { ok: false, problem: `计划里没有部分「${wanted}」` }
    } else {
      const waiting = waitingOf(project)
      if (waiting.anomaly) return { ok: false, problem: waiting.anomaly }
      if (waiting.pending.length === 0) return { ok: false, problem: '现在没有部分在等你确认' }
      part = waiting.pending[0]
    }

    const latest = latestRecord(project.records, part.id)
    if (latest?.status !== RECORD_STATUS.needsUserVerification) {
      return {
        ok: false,
        problem: `部分 ${part.id} 没有待确认的回报（最近一次是「${latest?.status ?? '还没有回报'}」）`,
      }
    }

    // 覆盖的检查还是缺声明的旧检查：这份待确认材料不能按旧检查点头。
    // 先补写声明并逐条批准，再重新派分 / 验收拿到带新声明快照的结果。
    if (kind === RECORD_STATUS.confirmed) {
      const coveredOld = project.acceptance.filter(
        (item) => part.covers.includes(item.id) && (project.missingClaims ?? []).includes(item.id),
      )
      if (coveredOld.length > 0) {
        return {
          ok: false,
          problem: `部分 ${part.id} 覆盖的标准还是旧检查，不能按旧材料确认：${missingClaimsProblem(coveredOld)} —— 先在 acceptance.md 补写声明（不改标准正文），再用 /${commandName} approve-criteria 逐条批准；补全并批准之后再重新派分并验收它`,
        }
      }
    }

    // 检查 / 声明改过并重新批准之后，这份待确认材料已经作废：不能再用它点头
    // （也不能再按它打回），只能重新派分、重新验收。
    if ((project.stalePending ?? []).includes(part.id)) {
      return {
        ok: false,
        problem: `部分 ${part.id} 的旧待确认结果已作废：它覆盖的检查或声明后来改过并重新批准了，不能再按旧材料${kind === RECORD_STATUS.confirmed ? '确认' : '打回'}；请重新派分并验收它`,
      }
    }

    // 覆盖的检查 / 声明改了却还没批准：新声明不参与判定，旧材料也不能先点头。
    if (kind === RECORD_STATUS.confirmed) {
      const pendingForPart = (project.pendingCriteria ?? []).filter((id) => part.covers.includes(id))
      if (pendingForPart.length > 0) {
        return {
          ok: false,
          problem: `部分 ${part.id} 覆盖的标准检查还没批准：${pendingForPart.join('、')} —— 先用 /${commandName} approve-criteria 批准，再重新验收它`,
        }
      }
    }

    const written = writeRecords(project, [
      ...project.records,
      {
        partId: part.id,
        attempt: latest.attempt,
        at: stamp(),
        status: kind,
        summary: reason,
        evidence: latest.evidence,
        sessionId: '',
        blockedReason: '',
      },
    ])
    if (written) return { ok: false, problem: written }

    return { ok: true, part }
  }

  /** 用户把阻塞处理掉之后恢复：让这一部分重新可派分。 */
  function resolvePart(input) {
    const notUser = userOnly(input, '解除阻塞')
    if (notUser) return { ok: false, problem: notUser }

    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded

    const recordsIssue = recordsProblem(project)
    if (recordsIssue) return { ok: false, problem: recordsIssue }
    const reason = trimmedText(input?.reason)
    const reasonProblem = checkReason(reason, '解除阻塞')
    if (reasonProblem) return { ok: false, problem: reasonProblem }

    const blocked = project.parts.filter((candidate) => {
      const status = latestRecord(project.records, candidate.id)?.status
      if (status === RECORD_STATUS.blocked) return true
      // 盘上还留着「在飞」的也由用户解除：可能是别的进程断在半路，也可能是
      // 这一次结算没写回去（见 settleProblem）。插件不替谁重试，用户说了算。
      return status === RECORD_STATUS.running
    })
    const wanted = trimmedText(input?.part)

    let part = null
    if (wanted) {
      part = blocked.find((candidate) => candidate.id === wanted) ?? null
      if (!part) return { ok: false, problem: `部分 ${wanted} 既没在阻塞，也不在跑` }
    } else {
      if (blocked.length === 0) return { ok: false, problem: '现在没有部分处于阻塞或在跑' }
      if (blocked.length > 1) {
        return {
          ok: false,
          problem: `有多个部分卡着：${blocked.map((item) => item.id).join('、')}；请指定一个`,
        }
      }
      part = blocked[0]
    }

    const latest = latestRecord(project.records, part.id)
    const written = writeRecords(project, [
      ...project.records,
      {
        partId: part.id,
        attempt: latest.attempt,
        at: stamp(),
        status: RECORD_STATUS.resolved,
        summary: reason,
        evidence: [],
        sessionId: '',
        blockedReason: '',
      },
    ])
    if (written) return { ok: false, problem: written }

    return { ok: true, part }
  }

  /** 成功返回 null，失败返回可读原因。 */
  function writeRecords(project, records) {
    try {
      commit.save(project.slug, { parts: records })
      return null
    } catch (error) {
      return `写不了部分记录：${reasonOf(error)}`
    }
  }

  /**
   * 收尾验收：所有部分都过了之后，真的要跑一遍项目的验收标准。
   *
   * 「完成」不能只是记账 —— 这条记录是全项目唯一一次整体验证。
   */
  function acceptRun(input) {
    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded

    // 收尾验收不查一般意义上的「批准」；但整体核对自己的批准失效 / 缺声明必须拦住。
    const problem = firstProblem(project, [
      'acceptance',
      'contract',
      'missingClaims',
      'overall',
      'overallClaims',
    ])
    if (problem) return { ok: false, problem }
    if (project.acceptanceRunProblem) {
      return { ok: false, problem: `收尾验收记录读不出来：${project.acceptanceRunProblem}` }
    }
    if ((project.pendingCriteria ?? []).length > 0) {
      return {
        ok: false,
        problem: `这些标准的检查还没批准：${project.pendingCriteria.join('、')} —— 先 /${commandName} approve-criteria`,
      }
    }
    if (!project.allPartsVerified) {
      const left = project.parts.filter((part) => !project.verified.has(part.id)).length
      return { ok: false, problem: `还有 ${left} 个部分没验收通过，现在做收尾验收不算数` }
    }
    if (project.acceptancePending) {
      return { ok: false, problem: '上一轮收尾验收还在等用户确认：先确认或打回' }
    }

    const summary = trimmedText(input?.summary)
    const claimed = listOf(input?.evidence)
      .map((item) => trimmedText(item))
      .filter((item) => item.length > 0)

    // 文本可以是假的，命令不行：配了核对命令就由插件自己跑一遍。
    // 配了却跑不了（宿主没给执行器）要拒绝，不能当作「没配」静默跳过 ——
    // 那样用户以为整体检查过了，其实一次都没跑。这里与 checks.js 的 fail-closed 对齐。
    let checked = null
    if (project.verify && typeof runVerify !== 'function') {
      return {
        ok: false,
        problem:
          '项目配了整体核对命令，但插件拿不到执行能力：这条命令必须先真的跑过一遍，收尾验收才算数',
      }
    }
    if (project.verify && typeof runVerify === 'function') {
      let outcome
      try {
        outcome = runVerify(project.verify.command)
      } catch (error) {
        outcome = { ok: false, code: -1, output: reasonOf(error) }
      }

      // 整体核对也固定保存当时已批准的声明；它不占 AC 编号，单独进记录。
      checked = { command: project.verify.command, ...outcome, snapshot: snapshotOf(project.verify) }

      if (!outcome.ok) {
        return {
          ok: false,
          problem: `核对命令没通过（退出码 ${outcome.code}），收尾验收不算数：\n${tail(outcome.output, 12).join('\n')}`,
          checked,
        }
      }
    }

    // 收尾不是「每个部分都过了」的加总：所有可执行标准的检查再跑一遍。
    // 判断型标准在这里不出现 —— 它们已在部分层面由用户确认过，不是机械判定。
    const executable = project.acceptance.filter((item) => item.check.kind !== 'judgement')
    const rerun =
      executable.length > 0
        ? checkRunner.run(executable, '收尾验收')
        : { checks: [], failures: [], judgements: [] }
    if (rerun.problem) return { ok: false, problem: rerun.problem, checked }
    archiveOutputs(project, rerun.checks)

    if (rerun.failures.length > 0) {
      return {
        ok: false,
        problem: `收尾验收没通过：${rerun.failures
          .map((item) => item.id)
          .join('、')}\n${rerun.failures
          .map((item) => `${item.id}：${item.detail}`)
          .join('\n')}`,
        checked,
        checks: rerun.checks,
      }
    }

    const evidence = [...claimed]
    for (const item of rerun.checks) {
      evidence.push(`检查 ${item.id} ${item.ok ? '通过' : '不通过'}：${item.detail.split(/\r?\n/)[0]}`)
    }
    if (checked) {
      evidence.push(`核对：${checked.command} → 退出码 ${checked.code}（插件自己跑的）`)
      for (const line of tail(checked.output, 8)) evidence.push(`核对：${line}`)
    }

    if (evidence.length === 0) {
      return { ok: false, problem: '收尾验收必须给证据：真的跑过验收标准之后的输出' }
    }
    if (!summary) return { ok: false, problem: '收尾验收要写一句摘要：逐条验收标准的结论' }

    const attempt =
      project.acceptanceRun.filter((record) => !isVerdictStatus(record.status)).length + 1
    const record = {
      partId: ACCEPTANCE_ID,
      attempt,
      at: stamp(),
      status: RECORD_STATUS.needsUserVerification,
      summary,
      evidence,
      // 被重跑的每条 AC 检查都带着当时声明快照；整体核对单独一条，不混进 AC 列表。
      checks: rerun.checks,
      overall: checked
        ? {
            command: checked.command,
            ok: checked.ok === true,
            code: checked.code,
            snapshot: checked.snapshot,
          }
        : null,
      reason: '',
    }

    try {
      commit.save(project.slug, {
        acceptanceRun: [...project.acceptanceRun, record],
      })
    } catch (error) {
      return { ok: false, problem: `写不了收尾验收记录：${reasonOf(error)}` }
    }

    return { ok: true, attempt }
  }

  function acceptProject(input) {
    return decideAcceptance(input, RECORD_STATUS.accepted)
  }

  function declineAcceptance(input) {
    return decideAcceptance(input, RECORD_STATUS.returned)
  }

  function decideAcceptance(input, kind) {
    const notUser = userOnly(input, '确认或打回收尾验收')
    if (notUser) return { ok: false, problem: notUser }

    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded
    const confirmed = kind === RECORD_STATUS.accepted
    // 整体核对批准失效或还缺声明时，收尾验收不能点头；打回旧结果仍然允许。
    if (confirmed) {
      // 验收标准里还有旧检查缺声明：收尾确认同样不能点头，先补写并逐条批准。
      const claimsGate = missingClaimsGate(project)
      if (claimsGate) return { ok: false, problem: claimsGate }
      const gate = overallGateProblem(project)
      if (gate) return { ok: false, problem: gate }
      // 那次重跑之后有检查 / 声明改过并重批，或计划 / 整体核对被重新批准：
      // 旧收尾结果作废，不能直接点头；必须重新跑一遍收尾验收。
      if (project.acceptanceStale === true) {
        return {
          ok: false,
          problem:
            '上一轮收尾验收的旧结果已作废：那次重跑之后有检查或声明改过并重新批准了（或计划被重新批准），旧结果不能再确认；先重新验收受影响的部分，再用 manager_accept 重新跑一遍收尾验收',
        }
      }
      // 覆盖的检查 / 声明改了却还没批准：新声明不参与判定，旧结果也不能先点头。
      if ((project.pendingCriteria ?? []).length > 0) {
        return {
          ok: false,
          problem: `这些标准的检查还没批准：${project.pendingCriteria.join('、')} —— 先 /${commandName} approve-criteria 批准，再重新跑收尾验收`,
        }
      }
      if (!project.allPartsVerified) {
        const left = project.parts.filter((part) => !project.verified.has(part.id)).length
        return {
          ok: false,
          problem: `还有 ${left} 个部分没验收通过（或旧结果已作废）：先重新验收这些部分，再重新跑收尾验收`,
        }
      }
    }
    const last = project.acceptanceRun[project.acceptanceRun.length - 1]

    if (!last || last.status !== RECORD_STATUS.needsUserVerification) {
      return { ok: false, problem: '现在没有待你确认的收尾验收' }
    }

    const reason = confirmed && !trimmedText(input?.reason)
      ? '用户确认（未写说明）'
      : trimmedText(input?.reason)

    const problem = checkReason(reason, confirmed ? '确认' : '打回收尾验收')
    if (problem) return { ok: false, problem }

    const record = {
      partId: ACCEPTANCE_ID,
      attempt: last.attempt,
      at: stamp(),
      status: kind,
      summary: last.summary,
      evidence: last.evidence,
      reason,
    }

    try {
      commit.save(project.slug, {
        acceptanceRun: [...project.acceptanceRun, record],
      })
    } catch (error) {
      return { ok: false, problem: `写不了收尾验收记录：${reasonOf(error)}` }
    }

    return { ok: true, confirmed }
  }

  /**
   * 放弃一个项目：不删文件，只是把它标成放弃。
   *
   * 通用工具必须能体面地退出 —— 以前想丢掉一个项目只能手动删目录。
   */
  function abandonProject(input) {
    const notUser = userOnly(input, '放弃项目')
    if (notUser) return { ok: false, problem: notUser }

    const loaded = reader.load(input, { allowAbandoned: true })
    if (!loaded.ok) return loaded

    const { project } = loaded
    if (project.phase === PHASE.abandoned) {
      return { ok: false, problem: '这个项目已经放弃了' }
    }

    const reason = trimmedText(input?.reason)
    const problem = checkReason(reason, '放弃项目')
    if (problem) return { ok: false, problem }

    try {
      commit.save(project.slug, {
        project: {
          ...project,
          phase: PHASE.abandoned,
          approvals: [...project.approvals, { at: stamp(), kind: 'abandoned', note: reason }],
        },
      })
    } catch (error) {
      return { ok: false, problem: `写不了项目状态：${reasonOf(error)}` }
    }

    return { ok: true }
  }

  /**
   * 验收标准改完之后，把它重新纳入流程。
   *
   * 标准本身还是由用户改文件（插件没有改标准的入口），这条的作用是：
   * 重新读一遍、更新指纹、退回待批准 —— 否则改过之后就再也批不了。
   */
  function reopenCriteria(input) {
    const notUser = userOnly(input, '重开验收标准')
    if (notUser) return { ok: false, problem: notUser }

    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded

    const reopened = criteriaPatch({ project, acceptance: project.acceptance })
    if (reopened.problem) return { ok: false, problem: reopened.problem }

    try {
      commit.save(project.slug, {
        project: {
          ...project,
          ...reopened.patch,
          phase: PHASE.awaitingApproval,
          approvals: [...project.approvals, { at: stamp(), kind: 'criteria', note: '' }],
        },
      })
    } catch (error) {
      return { ok: false, problem: `写不了项目状态：${reasonOf(error)}` }
    }

    return { ok: true, count: project.acceptance.length }
  }

  /**
   * 迁移旧格式项目：先备份，再把验收标准迁成新格式（一律判断型），
   * 退回规划阶段 —— 旧计划没有覆盖关系，得重新提交一份。
   */
  /** 只批准「检查」：文字没变的前提下，允许一条一条地重新钉。 */
  function approveCriteria(input) {
    const notUser = userOnly(input, '批准验收标准的检查')
    if (notUser) return { ok: false, problem: notUser }

    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded
    if (project.acceptanceProblem) return { ok: false, problem: project.acceptanceProblem }

    // 旧检查补写声明后才能批准：点名缺哪几条、缺哪几项，并给出下一步该走的批准动作。
    // 指定了编号时只看选中的那几条 —— 没选中的缺声明条目不该挡住别的检查单独批准。
    const wanted = listOf(input?.ids)
    const missingGate = missingClaimsGateFor(
      project.acceptance.filter((item) => wanted.length === 0 || wanted.includes(item.id)),
      project.verifyPending === true,
    )
    if (missingGate) return { ok: false, problem: missingGate }

    // 整体核对只走计划批准契约：改过 / 缺声明时，单条检查批准也先停手。
    const overall = overallGateProblem(project)
    if (overall) return { ok: false, problem: overall }

    const pending = (project.pendingCriteria ?? []).filter(
      (id) => wanted.length === 0 || wanted.includes(id),
    )
    if (pending.length === 0) {
      return { ok: false, problem: '没有待批准的检查：这一条已经是当前检查' }
    }

    const at = stamp()
    const refreshed = refreshCheckApprovals({ project, ids: pending, at })
    if (refreshed.problem) return { ok: false, problem: refreshed.problem }

    try {
      commit.save(project.slug, {
        project: {
          ...project,
          ...refreshed.patch,
          // `acceptance` 是读出来的派生阶段，不落盘：单条批准只改检查批准，
          // 不能顺手把「待收尾验收」写进 project.md（否则旧结果作废后会派不动）。
          phase: project.phase === PHASE.acceptance ? PHASE.executing : project.phase,
          approvals: [...project.approvals, { at, kind: 'criteria', note: pending.join('、') }],
        },
      })
    } catch (error) {
      return { ok: false, problem: `写不了项目状态：${reasonOf(error)}` }
    }

    // 回话与面板要摊开「这次批准的是哪几条、它们的新声明是什么」，不是只报编号。
    const approved = pending.map((id) => {
      const item = project.acceptance.find((candidate) => candidate.id === id)
      return { id, text: item.text, check: item.check }
    })

    return { ok: true, ids: pending, count: pending.length, approved }
  }

  /** 迁移只做转发：具体流程在 migrate.js 里。 */
  function migrateProject(input) {
    return migration.migrate(input)
  }

  /**
   * 验收依据有没有被动过。返回被改/被删的路径；空数组表示没动。
   * 拿不到指纹能力时按「都不可信」处理 —— 宁可停下，不假装验过。
   */
  function brokenContract(project) {
    return brokenContractPaths(project, fileHash)
  }

  function contractProblem(project) {
    const broken = brokenContract(project)
    if (broken.length === 0) return ''
    return `验收依据被改过（${broken.join('、')}）：先 /${commandName} contract 重新确认，再继续验收`
  }

  /** 「阶段可执行且已批准」只有这一处判定；措辞有两种（派分口不说「已退回」）。 */
  function stageUsable(project) {
    const executing = project.phase === PHASE.executing || project.phase === PHASE.acceptance
    return executing && project.approved
  }

  function stageProblem(project) {
    if (stageUsable(project)) return ''
    return `计划尚未批准或已退回；先用 /${commandName} approve 批准`
  }

  /**
   * 缺声明的旧检查（AC）：点名缺哪几条、缺哪几项，以及下一步该走哪个批准动作。
   * 只给一组标准用 —— 单独批准只选了几条时，没选的缺声明条目不挡这次操作。
   * 整体核对已经失效待重批时，顺序是先补写、再重批计划、最后逐条批准 AC：
   * 单条批准会被整体核对闸门挡住，不能给相反的建议。
   */
  function missingClaimsGateFor(acceptance, verifyPending = false) {
    const problem = missingClaimsProblem(acceptance)
    if (!problem) return ''
    const next = verifyPending
      ? `先补写声明，再用 /${commandName} approve 重新批准计划（只重钉整体核对）；重新批准后这些 AC 检查仍待批准，再用 /${commandName} approve-criteria 逐条批准`
      : `计划已批准过的，再用 /${commandName} approve-criteria 逐条批准这些检查；计划还没批准的，补写后直接 /${commandName} approve 批准计划`
    return `这些标准的检查还缺声明：${problem} —— 这些是旧检查，先在 acceptance.md 补写声明（不改标准正文）；${next}；缺声明的条目不能被批准，补齐并批准之前不能验收或收尾`
  }

  /** 整个项目里还缺声明的标准：验收、收尾、收尾确认与重新批准计划前都先过这一道。 */
  function missingClaimsGate(project) {
    return missingClaimsGateFor(project.acceptance, project.verifyPending === true)
  }

  /** 整体核对缺声明（旧项目）：点名缺哪几项、下一步补写并重新批准计划。 */
  function verifyClaimsGate(project) {
    if (!project.verifyMissingClaims) return ''
    const missing = missingOverallClaims(project.verify)
    return `整体核对还缺声明「${missing.join('」「')}」：先在 project.md 的「## 核对」里补写，再用 /${commandName} approve 重新批准计划`
  }

  /** 整体核对改过、当前计划批准失效：先重新批准计划，别的入口一律停住。 */
  function verifyStaleGate(project) {
    if (!project.verifyPending) return ''
    return `整体核对在这次批准之后被改过，当前计划批准已失效：先用 /${commandName} approve 重新批准计划`
  }

  function overallGateProblem(project) {
    return verifyStaleGate(project) || verifyClaimsGate(project)
  }

  /** 用户专属动作的同一道锁：文案统一成「只有用户能…」。 */
  function userOnly(input, what) {
    return trimmedText(input?.by) === 'user' ? '' : `只有用户能${what}`
  }

  /** 前置条件的名字 → 判断。顺序不在这里，由每个入口传进来的列表决定。 */
  const PRE = {
    records: recordsProblem,
    approval: approvalProblem,
    plan: planProblem,
    acceptance: acceptanceProblem,
    contract: contractProblem,
    planned: plannedProblem,
    stage: stageProblem,
    missingClaims: missingClaimsGate,
    overall: verifyStaleGate,
    overallClaims: verifyClaimsGate,
  }

  /** 逐个跑，返回第一条不满足的原因；空串表示都满足。列表的顺序就是先报哪一条。 */
  function firstProblem(project, order) {
    for (const name of order) {
      const problem = PRE[name](project)
      if (problem) return problem
    }
    return ''
  }

  /**
   * 记录里只留输出尾巴；长输出或失败的检查，完整内容另存一份日志，
   * 记录里留一个指针。写不进去不影响判定 —— 日志是佐证，不是闸门。
   */
  function archiveOutputs(project, checks) {
    if (typeof writeLog !== 'function') return

    for (const check of checks ?? []) {
      if (!check.raw) continue
      const interesting = !check.ok || check.raw.split(/\r?\n/).filter((line) => line.trim()).length > 12
      if (!interesting) continue

      const name = `${stamp().replace(/[:.]/g, '-')}-${check.id}.log`
      try {
        writeLog(project.slug, name, check.raw)
        check.detail = `${check.detail}\n完整输出：.scratch/${project.slug}/logs/${name}`
      } catch {
        // 日志写不进去不影响判定
      }
    }
  }

  /** 契约文件换了内容之后，由用户重新钉指纹；钉完要重新批准，不自动续跑。 */
  function reopenContract(input) {
    const notUser = userOnly(input, '重新确认契约文件')
    if (notUser) return { ok: false, problem: notUser }

    const loaded = reader.load(input)
    if (!loaded.ok) return loaded

    const { project } = loaded
    const entries = project.contract ?? []
    if (entries.length === 0) return { ok: false, problem: '这个项目没有契约文件' }
    if (typeof fileHash !== 'function') {
      return { ok: false, problem: '插件没有拿到文件指纹能力，确认不了契约文件' }
    }

    const hashed = hashContract(entries, fileHash)
    if (hashed.problem) return { ok: false, problem: hashed.problem }

    try {
      commit.save(project.slug, {
        project: {
          ...project,
          phase: PHASE.awaitingApproval,
          acceptanceHash: '',
          contract: hashed.hashed,
          approvals: [...project.approvals, { at: stamp(), kind: 'contract', note: '' }],
        },
      })
    } catch (error) {
      return { ok: false, problem: `写不了项目状态：${reasonOf(error)}` }
    }

    return { ok: true, count: hashed.hashed.length }
  }

  function status(requested) {
    const resolved = reader.resolveProject(requested)
    if (resolved.problem) return { ok: false, problem: resolved.problem }

    const loaded = reader.load({ project: resolved.slug }, { allowAbandoned: true, allowLegacy: true })
    if (!loaded.ok) return loaded
    return { ok: true, project: loaded.project }
  }


  function stamp() {
    return new Date(now()).toISOString()
  }

  // 说明：`nextPart` / `dispatchNext` 没有生产调用点（命令与工具都走 dispatchAll），
  // 但它们是「一步一步驱动状态机」的测试入口，177 处用例依赖；保留，别再当死代码删。
  return {
    startProject,
    submitPlan,
    approvePlan,
    rejectPlan,
    nextPart,
    dispatchNext,
    dispatchAll,
    verifyPart,
    confirmPart,
    declinePart,
    requestBlock,
    blockReport,
    resolvePart,
    acceptRun,
    acceptProject,
    declineAcceptance,
    abandonProject,
    reopenCriteria,
    reopenContract,
    approveCriteria,
    migrateProject,
    status,
  }
}

function buildPrompt({
  project,
  part,
  attempt,
  contextFiles = [],
  baseCommit = null,
  dirty = null,
}) {
  const acceptance = project.acceptance
    .map((item) => `  - ${item.id} ${item.text}（${describeCheck(item.check)}）`)
    .join('\n')
  const files = part.files.map((file) => `  - ${file}`).join('\n')

  // 上一轮没过的地方要带进来：重试的子对话得知道自己要补什么，而不是再猜一遍。
  const previous = project.records
    .filter((record) => record.partId === part.id && record.status === RECORD_STATUS.returned)
    .pop()

  const retry =
    previous === undefined
      ? []
      : previous.checks?.length > 0
        ? [
            '',
            '上一轮这里没过，这一轮要补上：',
            ...previous.checks
              .filter((item) => !item.ok)
              .map((item) => `  - ${item.id}：${item.detail.replace(/\r?\n/g, '\n    ')}`),
          ]
        : ['', '上一轮这里没过，这一轮要补上：', `  - ${previous.summary}`]

  // 用户打回时写的理由要原话带给重派出去的子对话：它得知道用户在意什么，
  // 而不是重猜一遍。理由存在裁决记录里（`reason` 与 `summary` 收的是同一段文字），
  // 取这一部分最近一条打回记录 —— 与「检查没过」并列，两者都有就都写。
  const declined = project.records
    .filter((record) => record.partId === part.id && record.status === RECORD_STATUS.declined)
    .pop()
  const declineReason = (declined?.reason || declined?.summary || '').trim()
  const decline =
    declineReason === ''
      ? []
      : ['', `上一轮用户打回，原话：${declineReason.replace(/\r?\n/g, '\n    ')}`]

  // 重试轮也要把上一轮的审查带上：换一轮不该把发现丢了。
  // 审查写在「候选完成」那条记录上，而打回结论是另一条记录 —— 所以往回找最近一条带审查的，
  // 不只看 previous。
  const lastReviewed = [...project.records]
    .reverse()
    .find((record) => record.partId === part.id && hasReview(record.review))
  const retryReview =
    previous !== undefined && lastReviewed !== undefined
      ? ['', '上一轮你交的审查（这一轮别把发现丢了）：', ...reviewPromptLines(lastReviewed.review)]
      : []

  const context =
    contextFiles.length === 0
      ? []
      : [
          '',
          '开工前先读这些文件，以既有约定为准，不要另起一套：',
          ...contextFiles.map((file) => `  - ${file}`),
        ]

  // 固定点：派分前的 HEAD + 已脏文件。子对话拿它对照自己的改动；
  // 不是 git 仓库或查不了时如实写，插件照记，不把「没查成」当成「没审查」。
  const fixed = [
    '',
    '固定点（对照自己改动用）：',
    `  - 派分前的 HEAD：${baseCommit ?? '（拿不到：不是 git 仓库，或 git 跑不起来）'}`,
    `  - 派分前已经脏了的文件：${dirty && dirty.length > 0 ? dirty.join('、') : '（无）'}`,
    `  - 收工前用 \`git diff ${baseCommit ?? '<HEAD>'} -- <会改动的文件>\` 看自己改了什么；查不了 diff 就在审查里注明「查不了 diff」，插件照记。`,
  ]

  // 三段审查的要求与要点。只内联要点，不贴技能全文：子对话读不到那两个审查技能。
  // 接口先讲清：架构轴要两条固定前缀的条目（开工前的接口草案、收工时的接口变化回答），
  // 与 report-rules.js 的校验共用同一对常量，改前缀只改那一处；缺一条这次「完成」就是回报不合规。
  const review = [
    '',
    '开工前先做架构扫描，只对本部分声明的文件集：',
    '  - 逐块做 deletion test：删掉它，复杂度会集中到少数深模块，还是只是挪了个地方？',
    '  - 文件集之外的加深机会只写进回报的「架构」轴，这一轮不要动手。',
    '',
    '接口先讲清（两条都写进架构轴，前缀原样照写；缺一条这次「完成」就判回报不合规、要重做）：',
    `  - 开工前先写一条以「${INTERFACE_DRAFT_PREFIX}」开头的条目：这次会碰到的接口（函数 / 模块 / 命令）、谁在调、入参、返回、错误、顺序约束，能带文件位置就带上。`,
    `  - 收工时再写一条以「${INTERFACE_CHANGE_PREFIX}」开头的条目：接口变深了、变浅了还是没变，并给出理由，同样带上文件位置。`,
    '',
    '收工前做两轴自审，结论写进 review（架构 / 标准 / 规格三段，每条都要带文件位置）：',
    '  - 标准轴：对照上面的仓库约定文件，再对一遍下面的坏味道清单；',
    `  - 规格轴：对照部分标题「${part.title}」与它覆盖的验收标准（${part.covers.join('、')}）—— 少了什么、多做了什么。`,
    '',
    '坏味道清单（12 条，命中才写；没命中就写一句「无」，也要带文件位置）：',
    '  1. 神秘命名：名字没说清它做什么、装什么',
    '  2. 重复代码：同样的逻辑形状在不止一处出现',
    '  3. 依恋情结：方法更关心别的对象的数据',
    '  4. 数据泥团：同几个字段总是一起出现',
    '  5. 基本类型偏执：该有类型的概念用裸字符串/数字顶着',
    '  6. 重复的 switch/if 级联：同一个类型判断散在多处',
    '  7. 霰弹式修改：一个小改动要改很多文件',
    '  8. 发散式变化：一个文件因几个不相关的原因被改',
    '  9. 夸夸其谈通用性：为 spec 没有的需求加抽象/参数/钩子',
    '  10. 过长的消息链：a.b().c().d() 这种穿越式调用',
    '  11. 中间人：一层只做转发',
    '  12. 被拒绝的遗赠：子类/实现方忽略或推翻继承来的东西',
  ]

  return [
    `你是「${project.name}」这个项目里的子对话，只负责下面这一个部分（第 ${attempt} 次尝试）。`,
    '',
    `部分编号：${part.id}`,
    `部分标题：${part.title}`,
    '会改动的文件：',
    files,
    `要求的证据类型：${part.evidence}`,
    ...context,
    '',
    '项目目标：',
    project.goal,
    '',
    '项目的验收标准：',
    acceptance,
    ...retry,
    ...decline,
    ...retryReview,
    ...fixed,
    ...review,
    '',
    '要求：',
    '1. 只做这个部分，不要顺手改别的部分负责的文件。',
    '2. 收工时把报告直接作为你最后一条助手消息发回来（报告本身不要用工具提交，前后也不要加说明文字）：一个合法的 JSON 对象，也可以放在 ```json 代码块里。字段：status（done / needs-user-verification / blocked）、summary、evidence；报完成时再带 review 三段；报阻塞时再带 blockedCondition 与 blockedReason。',
    '3. 证据必须可复现：测试输出、构建结果、命令输出或产物。每条证据以「' +
      part.evidence +
      '：」开头，不要写「我确认过了」。',
    '4. 报完成（status: done）时必须同时交 review 三段（architecture / standards / spec）：每段至少一条，每条都带文件路径或「文件:行」；架构轴还要各有一条以「接口：」「接口变化：」开头的条目。缺段、缺这两条、或有一条写不清位置，都算「回报不合规」、可以重试。',
    '5. 审查不是证据：evidence 照旧要按上面的类型写；review 只记录，不参与验收判定。',
    '6. 只有三种情况报 blocked：同一个原因连续失败、缺只有用户能提供的东西、需要改验收标准。',
    '   报 blocked 必须同时给 blockedCondition（repeated-failure / missing-user-input / criteria-change）与 blockedReason（需要用户提供什么）。',
  ].join('\n')
}

/** 把一段审查排成提示词里的几行：`  - 架构：…`，续行缩进四格。 */
function reviewPromptLines(review) {
  const normalized = normalizeReview(review)
  const lines = []
  for (const axis of REVIEW_AXES) {
    for (const item of normalized[axis.key]) {
      lines.push(`  - ${axis.label}：${item.replace(/\r?\n/g, '\n    ')}`)
    }
  }
  return lines
}



function checkGoal(goal) {
  if (!goal) return '目标不能为空'
  for (const line of goal.split(/\r?\n/)) {
    if (HEADING_LINE.test(line)) {
      return '目标里不能有 markdown 标题行（# 开头）：那会把状态文件截断'
    }
    if (PHASE_LINE.test(line)) {
      return '目标里不能有以「阶段：」开头的行：那会和状态字段混淆'
    }
  }
  return ''
}
