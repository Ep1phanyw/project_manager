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
  createSessionArming,
  doctorReport,
  doctorReportForWorkspace,
  headCommit,
  notifyDecision,
  originChecker,
  readWorkspaceFile,
  registerFlowSkills,
  registerPanelRoutes,
  snapshotter,
  takePendingNotices,
  workspaceProjects,
  writeProjectLog,
} from './lib/host.js'
import { createProjectState } from './lib/project-state.js'
import { createFsStore } from './lib/store.js'
import { registerTools } from './lib/tool-defs.js'

import { readEvidenceTypes, readParallelLimit, readPreRun, readSnapshotMode } from './lib/config.js'
import { subagentsOf } from './lib/capabilities.js'
import { createFingerprinter } from './lib/fingerprint.js'
import { changedSinceHead, strayChanges } from './lib/git.js'
import { runCommandCapture } from './lib/exec.js'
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

  // 会话武装的表跟着这次加载走：插件重新加载 / DSH 重启后，会话要重新 `/manager`。
  // 它只被 `/manager` 与工具的执行入口使用 —— 面板路由不经过它。
  const arming = createSessionArming()

  registerFlowSkills(ctx)

  /** 自检要把当前配置带进去，所以在这里把配置绑上，装配本身在 lib/host.js。 */
  const reportDoctor = (ctxRef, agent) =>
    doctorReport(ctxRef, agent, { snapshotMode, evidenceTypes, arming })
  // 面板的「自检」抽屉读同一个装配，但按显式工作区跑：不碰会话，也不碰武装。
  const reportPanelDoctor = (workspace) =>
    doctorReportForWorkspace(ctx, workspace, { snapshotMode, evidenceTypes })

  registerPanelRoutes(ctx, stateAt, { doctorReport: reportPanelDoctor })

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
      // 派分前的 HEAD 是子对话审查的固定点：拿它对照自己的改动（拿不到就是 null）。
      headCommit: () => headCommit(workspace),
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

  /**
   * 命令那条路的裁决通知：命令只管「用户做了什么」，工作区与会话在这里补上。
   * 投递失败由 lib/host.js 静默退回「待通知」；这里再兜一层，绝不改变裁决结果。
   */
  async function notifyCommandDecision(agent, decision) {
    try {
      const workspace = await ctx.workingDirectory.ensure(agent)
      return await notifyDecision(ctx, { workspace, agent, source: '命令', ...decision })
    } catch {
      return { mode: 'failed' }
    }
  }

  /** 工具结果开头的「待通知」：裁决时没找到会话留下的那几笔，这次调用带回并清掉。 */
  async function pendingNoticesFor(agent) {
    try {
      const workspace = await ctx.workingDirectory.ensure(agent)
      return takePendingNotices(workspace)
    } catch {
      return []
    }
  }

  /** 按会话列出这个工作区已有的项目名（拒绝文案、`/manager status` 回话共用）。 */
  const listWorkspaceProjects = (agent) => workspaceProjects(ctx, agent)

  registerTools({
    ctx,
    stateFor,
    deps: {
      commandName: COMMAND_NAME,
      evidenceTypes,
      arming,
      // 未武装时的拒绝文案要点名这个工作区已有的项目，让用户照着就能跑。
      listProjects: listWorkspaceProjects,
      // 面板 / 命令裁决时没找到会话，留下的「待通知」由下一次工具调用带回。
      takePendingNotices: pendingNoticesFor,
    },
  })
  registerCommand({
    ctx,
    stateFor,
    deps: {
      doctorReport: reportDoctor,
      bootstrap,
      commandName: COMMAND_NAME,
      arming,
      notifyDecision: notifyCommandDecision,
      // `/manager status` 在工作区里还没有项目时，用同一份清单决定回哪句话。
      listProjects: listWorkspaceProjects,
    },
  })
}

