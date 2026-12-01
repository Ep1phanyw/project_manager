/**
 * dsh-project-manager-plugin — 项目编排插件的宿主半侧入口。
 *
 * 这里只做接线：注册命令与工具、把会话接到状态机上。
 * 工具的名字、schema 与回话在 `lib/tool-defs.js`，`/manager` 的关键字分派在
 * `lib/command.js`，平台适配器全在 `lib/host.js`；状态机在 `lib/project-state.js`。
 */

import { join } from 'node:path'

import { registerCommand } from './lib/command.js'
import {
  bootstrap,
  childRunner,
  originChecker,
  readWorkspaceFile,
  registerFlowSkills,
  registerPanelRoutes,
  shadowedSkills,
  snapshotter,
  writeProjectLog,
} from './lib/host.js'
import { createProjectState } from './lib/project-state.js'
import { createFsStore } from './lib/store.js'
import { registerTools } from './lib/tool-defs.js'

import { readEvidenceTypes, readParallelLimit, readPreRun, readSnapshotMode } from './lib/config.js'
import { describeCapabilities, detectCapabilities, subagentsOf } from './lib/capabilities.js'
import { createFingerprinter } from './lib/fingerprint.js'
import { FLOW, flowSkillRegistrations } from './lib/skills.js'
import { changedSinceHead, strayChanges } from './lib/git.js'
import { runCommandCapture } from './lib/exec.js'
import { detectDshVersion, detectExpectedRange, formatDoctorReport } from './lib/doctor.js'
import { workspaceContext } from './lib/workspace.js'

export const name = 'dsh-project-manager-plugin'

/**
 * 只有三项是硬依赖：少了它们，插件连存在意义都没有，缺了就不该加载。
 * 子对话能力是软依赖 —— 不进 inject，运行时探测：缺了还能规划、看状态。
 */
export const inject = ['commands', 'tools', 'workingDirectory']

const COMMAND_NAME = 'manager'



export function apply(ctx, config) {
  // 版本跨度放宽之后，先确认这个 DSH 版本给的能力还在：
  // 少一个就如实不动，而不是抛一身栈给用户。
  if (typeof ctx.commands?.register !== 'function' || typeof ctx.tools?.register !== 'function') {
    return
  }

  const snapshotMode = readSnapshotMode(config)
  const evidenceTypes = readEvidenceTypes(config)

  registerFlowSkills(ctx)
  registerPanelRoutes(ctx, stateAt)

  /** 把「这个版本到底给了什么」摊开 —— 坏在哪个接口上一眼看得到。 */
  async function doctorReport(ctxRef, agent) {
    const workspace = await ctxRef.workingDirectory.ensure(agent)
    const git = runCommandCapture('git --version', { cwd: workspace })
    const registrations = flowSkillRegistrations()
    const skills = ctxRef.get?.('skills')

    const detected = detectDshVersion()

    // 四项核心能力先按纯函数算：在不在、缺了会怎样。
    const available = detectCapabilities(ctxRef)

    return formatDoctorReport({
      version: detected.version,
      versionSource: detected.source,
      expected: detectExpectedRange(),
      workspace,
      projects: createFsStore(join(workspace, '.scratch')).listProjects(),
      capabilities: [
        ...describeCapabilities(available).map((item) => ({
          name: item.name,
          hard: item.hard,
          ok: item.present,
          note: item.consequence,
        })),
        {
          name: 'sessionController.prompt',
          ok: typeof ctxRef.get?.('sessionController')?.prompt === 'function',
          note: '自动把流程排进会话要用',
        },
        {
          name: 'skills.register',
          ok: typeof skills?.register === 'function',
          note: '随包分发技能要用',
        },
        {
          name: 'skills.list',
          ok: typeof skills?.list === 'function',
          note: '检测技能被本机盖住要用',
        },
      ],
      config: { snapshot: snapshotMode, evidenceTypes },
      git: { ok: git.ok, note: git.ok ? git.output.split(/\r?\n/)[0] : git.output || '跑不起来' },
      skills: {
        original: FLOW.map((skill) => skill.name).filter((name) =>
          registrations.some((item) => item.name === name),
        ),
        alias: FLOW.map((skill) => skill.alias).filter((name) =>
          registrations.some((item) => item.name === name),
        ),
        shadowed: await shadowedSkills(ctxRef),
      },
    })
  }

  /** 每次调用都按它所在会话的工作区解析状态目录，状态天然跟随会话。 */
  async function stateFor(agent) {
    const workspace = await ctx.workingDirectory.ensure(agent)
    return stateAt(workspace, agent)
  }

  /**
   * 按**显式工作区路径**装配状态机：会话只是「工作区从哪来」的一种来源。
   * 面板与将来的本地路由按用户选中的工作区读写状态，走的是这里。
   * 没有会话上下文时 `agent` 传 null —— 只读与批准类操作不需要它，
   * 需要派分的能力会在子对话那一层明说「没有会话上下文」。
   */
  function stateAt(workspace, agent = null) {
    const runInWorkspace = (command) => runCommandCapture(command, { cwd: workspace })

    return createProjectState({
      store: createFsStore(join(workspace, '.scratch')),
      commandName: COMMAND_NAME,
      runChild: childRunner(ctx, agent, workspace),
      hasOrigin: originChecker(workspace),
      contextFiles: () => workspaceContext(workspace),
      snapshot: snapshotMode === 'off' ? null : snapshotter(workspace, snapshotMode),
      evidenceTypes,
      strayCheck: (part, { baseline } = {}) => strayChanges(workspace, part.files, { baseline }),
      // 派分时先拍一张「已经脏了」的快照，越界才只报这一部分造成的改动。
      dirtyPaths: () => changedSinceHead(workspace)?.map((change) => change.path) ?? null,
      // 项目级整体检查与逐条检查跑的是同一条受控通道。
      runVerify: runInWorkspace,
      runCommand: runInWorkspace,
      readFile: (path) => readWorkspaceFile(workspace, path),
      fileHash: createFingerprinter(workspace),
      writeLog: (slug, name, text) => writeProjectLog(workspace, slug, name, text),
      preRun: readPreRun(config),
      maxParallel: readParallelLimit(config),
      capacity: () => {
        // 没有会话上下文时问不到并发上限：按「不知道」处理，不猜一个数。
        if (!agent) return null
        try {
          return subagentsOf(ctx)?.capacityOf?.(agent) ?? null
        } catch {
          return null
        }
      },
    })
  }

  registerTools({
    ctx,
    stateFor,
    deps: { commandName: COMMAND_NAME, evidenceTypes },
  })
  registerCommand({
    ctx,
    stateFor,
    deps: {
      doctorReport,
      bootstrap,
      commandName: COMMAND_NAME,
    },
  })
}

