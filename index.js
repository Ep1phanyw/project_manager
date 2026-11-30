/**
 * dsh-project-manager-plugin — 项目编排插件的宿主半侧入口。
 *
 * 这里只做三件事：注册命令与工具、写它们的 schema、把会话接到状态机上。
 * 跟 DSH 打交道的平台适配器全在 `lib/host.js`；状态机在 `lib/project-state.js`。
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
import { FLOW, flowSkillRegistrations, readSkill } from './lib/skills.js'
import { strayChanges } from './lib/git.js'
import { runCommandCapture } from './lib/exec.js'
import { detectDshVersion, detectExpectedRange, formatDoctorReport } from './lib/doctor.js'
import { workspaceContext } from './lib/workspace.js'

export const name = 'dsh-project-manager-plugin'

/**
 * 只有三项是硬依赖：少了它们，插件连存在意义都没有，缺了就不该加载。
 * 子对话能力是软依赖 —— 不进 inject，运行时探测：缺了还能规划、看状态。
 */
export const inject = ['commands', 'tools', 'workingDirectory']

const TOOL_START = 'manager_start'
const TOOL_PLAN = 'manager_plan'
const TOOL_RUN = 'manager_run'
const TOOL_VERIFY = 'manager_verify'
const TOOL_BLOCK = 'manager_block'
const TOOL_ACCEPT = 'manager_accept'
const TOOL_FLOW_SKILL = 'manager_flow_skill'
const COMMAND_NAME = 'manager'


/** 两个工具的结果形状一致：一句给人看的话。 */
const TEXT_OUTPUT = {
  schema: {
    type: 'object',
    properties: {
      ok: { type: 'boolean' },
      text: { type: 'string' },
    },
    required: ['ok', 'text'],
    additionalProperties: false,
  },
  render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
}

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
      strayCheck: (part) => strayChanges(workspace, part.files),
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
    deps: {
      registerTool,
      textOutput: TEXT_OUTPUT,
      commandName: COMMAND_NAME,
      evidenceTypes,
      tools: {
        TOOL_START,
        TOOL_PLAN,
        TOOL_RUN,
        TOOL_VERIFY,
        TOOL_BLOCK,
        TOOL_ACCEPT,
        TOOL_FLOW_SKILL,
      },
    },
  })
  registerCommand({
    ctx,
    stateFor,
    deps: {
      doctorReport,
      bootstrap,
      commandName: COMMAND_NAME,
      toolFlowSkill: TOOL_FLOW_SKILL,
    },
  })
}

/**
 * 两个工具的接线是一样的：解析会话工作区 → 交给状态机 → 失败就抛错。
 * 抛错而不是返回 ok:false，是为了让护栏落在工具返回值上：模型看到的是一次失败。
 */
function registerTool(ctx, stateFor, { name, description, parameters, run }) {
  ctx.effect(
    () =>
      ctx.tools.register({
        name,
        description,
        parameters,
        output: TEXT_OUTPUT,
        async execute(args, exec) {
          const state = await stateFor(exec.agent)
          const result = await run(args, state, exec)
          if (!result.ok) throw new Error(result.problem)
          return { ok: true, text: result.text }
        },
      }),
    `project_manager: ${name} tool`,
  )
}