import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  detectDshVersion,
  detectExpectedRange,
  formatDoctorReport,
  versionInRange,
  VERIFIED_VERSIONS,
} from '../lib/doctor.js'
import {
  bootstrap,
  createSessionArming,
  describeArming,
  diagnoseSkillShadowing,
  doctorReportForWorkspace,
} from '../lib/host.js'
import { flowSkillRegistrations } from '../lib/skills.js'

const FLOW_NAMES = ['wayfinder', 'to-spec', 'to-tickets']

/** 假的技能注册表：`winners` 是每个名字的胜出条目，`contents` 是 get 返回的正文。 */
function fakeRegistry({ winners = {}, contents = {}, get = true } = {}) {
  const calls = { list: [], get: [] }
  const skills = {}
  skills.list = async (options) => {
    calls.list.push(options)
    return Object.entries(winners).map(([name, entry]) => ({ name, ...entry }))
  }
  if (get) {
    skills.get = async (name, options) => {
      calls.get.push([name, options])
      return contents[name] === undefined ? undefined : { name, content: contents[name] }
    }
  }
  return { skills, calls }
}

/** 按插件真实注册的条目，造一份「插件 runtime 原名全部胜出」的注册表（与本机有没有同名技能无关）。 */
function ownWinners() {
  const registrations = flowSkillRegistrations()
  const winners = {}
  const contents = {}
  for (const item of registrations) {
    if (!FLOW_NAMES.includes(item.name)) continue
    winners[item.name] = {
      description: item.description,
      invocation: item.invocation,
      source: item.source,
      provider: 'runtime',
    }
    contents[item.name] = item.content
  }
  return { winners, contents }
}

const FLOW_FACTS = {
  original: FLOW_NAMES,
  alias: ['project-manager-wayfinder', 'project-manager-spec', 'project-manager-tickets'],
}
const NO_STANDALONE = { original: [], alias: [] }

/** 只关心技能段时，用这份最小事实跑纯格式化。 */
function reportWithSkills(skills) {
  return formatDoctorReport({
    version: '0.3.0-rc.4',
    expected: '>=0.2.3-alpha.2 <0.4.0',
    workspace: 'D:\\demo',
    projects: [],
    capabilities: [{ name: 'commands.register', ok: true }],
    config: { snapshot: 'files', evidenceTypes: ['test'] },
    git: { ok: true, note: 'git version 2.50.0' },
    skills,
  })
}

function fakeInstall(version) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-install-'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('从安装目录读真实版本', () => {
  const { dir, cleanup } = fakeInstall('0.2.3-alpha.2')
  try {
    assert.deepEqual(detectDshVersion({ DSH_INSTALL_DIR: dir }), { version: '0.2.3-alpha.2', source: 'DSH_INSTALL_DIR' })
  } finally {
    cleanup()
  }
})

test('没设 DSH_INSTALL_DIR 或读不到时返回空串，而不是抛错', () => {
  assert.deepEqual(detectDshVersion({}, undefined, {}), { version: '', source: '' })
  assert.deepEqual(detectDshVersion({ DSH_INSTALL_DIR: 'D:\\不存在' }, undefined, {}), {
    version: '',
    source: '',
  })
})

test('能从本插件自己的 package.json 读出期望范围', () => {
  assert.match(detectExpectedRange(), /\d+\.\d+\.\d+/)
})

test('版本范围判断：下界、上界、预发布版都照顾到', () => {
  const range = '>=0.2.3-alpha.2 <0.3.0'

  assert.equal(versionInRange('0.2.3-alpha.2', range), true)
  assert.equal(versionInRange('0.2.4', range), true)
  assert.equal(versionInRange('0.2.9', range), true)
  assert.equal(versionInRange('0.3.0', range), false)
  assert.equal(versionInRange('0.1.9', range), false)
  assert.equal(versionInRange('', range), null)
})

test('报告里逐项列出能力，缺的标出来并给结论', () => {
  const text = formatDoctorReport({
    version: '0.2.3-alpha.2',
    expected: '>=0.2.3-alpha.2 <0.3.0',
    workspace: 'D:\\demo',
    projects: ['pomodoro'],
    capabilities: [
      { name: 'commands.register', ok: true, hard: true },
      { name: 'subagents.startActivation', ok: false, hard: false, note: '服务不在' },
    ],
    config: { snapshot: 'files', evidenceTypes: ['test', 'build'] },
    git: { ok: true, note: 'git version 2.50.0' },
    skills: {
      flow: {
        original: ['wayfinder', 'to-spec', 'to-tickets'],
        alias: ['project-manager-wayfinder', 'project-manager-spec', 'project-manager-tickets'],
      },
      standalone: {
        original: ['improve-codebase-architecture', 'code-review'],
        alias: ['project-manager-architecture', 'project-manager-review'],
      },
      byPlugin: ['to-spec', 'to-tickets'],
      shadowed: [
        {
          name: 'wayfinder',
          source: 'user-agents',
          provider: 'filesystem',
          path: 'C:\\Users\\me\\.agents\\skills\\wayfinder\\SKILL.md',
        },
      ],
      unknown: [],
      unavailable: '',
    },
  })

  assert.match(text, /DSH 版本：0\.2\.3-alpha\.2/)
  assert.match(text, /范围判断：在范围内/)
  assert.match(text, /已验证清单：.*当前版本在清单里/)
  assert.match(text, /在  commands\.register/)
  assert.match(text, /缺  subagents\.startActivation　—— 服务不在/)
  assert.match(text, /git：可用/)
  assert.match(text, /流程技能：原名 3 个（wayfinder、to-spec、to-tickets）/)
  assert.match(text, /独立技能：原名 2 个（improve-codebase-architecture、code-review）/)
  assert.match(text, /别名 2 个（project-manager-architecture、project-manager-review）/)
  assert.match(text, /流程技能的正文由模型经 manager_flow_skill 取/)
  assert.match(text, /同名技能原名被别的条目盖住：wayfinder/)
  assert.ok(
    text.includes(
      'wayfinder（来源：user-agents，provider=filesystem，C:\\Users\\me\\.agents\\skills\\wayfinder\\SKILL.md）',
    ),
    text,
  )
  assert.match(text, /模型调不到插件注册的原名，流程正文走 manager_flow_skill/)
  assert.doesNotMatch(text, /被本机同名技能盖住/)
  assert.match(text, /同名优先级：插件 runtime 注册的 to-spec、to-tickets 胜出/)
  assert.match(text, /结论：缺子对话能力/)
  assert.match(text, /本环境跑不了项目/)
})

test('已验证清单包含 0.3.0-rc.1、0.3.0-rc.5 与 0.4.0-rc.2：升级后的自检认得出实测过的版本', () => {
  assert.ok(VERIFIED_VERSIONS.includes('0.2.3-alpha.2'), '老版本仍算已验证')
  assert.ok(VERIFIED_VERSIONS.includes('0.3.0-rc.1'), '0.3.0-rc.1 是实测过的版本')
  assert.ok(VERIFIED_VERSIONS.includes('0.3.0-rc.5'), '0.3.0-rc.5 是 0.9.0 真实补跑过的版本')
  assert.ok(VERIFIED_VERSIONS.includes('0.4.0-rc.2'), '0.4.0-rc.2 是 0.9.2 实际安装上验证过的版本')
  assert.ok(!VERIFIED_VERSIONS.includes('0.3.0-rc.4'), '0.9.0 没有在 rc.4 上补跑，不能写进清单')
  assert.ok(!VERIFIED_VERSIONS.includes('0.4.0'), '只实测了 rc.2，不能把 0.4.0 正式版写进清单')

  for (const version of ['0.3.0-rc.1', '0.3.0-rc.5', '0.4.0-rc.2']) {
    const text = formatDoctorReport({
      version,
      expected: '>=0.2.3-alpha.2 <0.5.0',
      workspace: 'D:\\demo',
      projects: [],
      capabilities: [],
      config: { snapshot: 'files', evidenceTypes: ['test'] },
      git: { ok: true, note: 'git version 2.51.0' },
      skills: {
        flow: { original: [], alias: [] },
        standalone: { original: [], alias: [] },
        byPlugin: [],
        shadowed: [],
        unknown: [],
        unavailable: '',
      },
    })

    assert.match(text, new RegExp(`DSH 版本：${version.replace(/\./g, '\\.')}`))
    assert.match(text, /范围判断：在范围内/)
    assert.match(text, /已验证清单：.*当前版本在清单里/)
  }
})

test('doctor 报告的武装状态一行：未武装说得清，武装后带时间', () => {
  // 武装状态不进 formatDoctorReport（它不属于技能面），由 doctorReport 附在报告末尾。
  const arming = createSessionArming()
  const agent = { id: 'session-1' }

  const before = describeArming(arming, agent)
  assert.match(before, /会话武装：本会话未武装/)
  assert.match(before, /先在本会话运行 \/manager/)
  assert.match(before, /manager_\* 工具一律被拒/)

  arming.arm(agent)
  assert.match(describeArming(arming, agent), /会话武装：本会话已武装（\d{4}-/)
})

test('状态目录按平台拼路径，不是写死的反斜杠', () => {
  const workspace = join('repo', 'demo')

  const text = formatDoctorReport({
    version: '0.2.3-alpha.2',
    expected: '',
    workspace,
    projects: [],
    capabilities: [],
    config: { snapshot: 'files', evidenceTypes: ['test'] },
    git: { ok: true, note: '' },
    skills: {
      flow: { original: [], alias: [] },
      standalone: { original: [], alias: [] },
      byPlugin: [],
      shadowed: [],
      unknown: [],
      unavailable: '',
    },
  })

  // 以前这里写死的是 `${workspace}\\.scratch`：Windows 上碰巧对，CI 是 Linux，
  // 会打出 /repo/demo\.scratch。用 join 拼，平台怎么分隔就怎么显示。
  assert.ok(text.includes(`状态目录：${join(workspace, '.scratch')}`), text)
})

test('没验证过的版本如实说：按能力探测跑', () => {
  const text = formatDoctorReport({
    version: '0.3.0',
    expected: '>=0.2.3-alpha.2 <0.4.0',
    workspace: 'D:\\demo',
    projects: [],
    capabilities: [{ name: 'subagents.startActivation', ok: true }],
    config: { snapshot: 'off', evidenceTypes: ['test'] },
    git: { ok: false, note: '找不到 git' },
    skills: {
      flow: { original: [], alias: [] },
      standalone: { original: [], alias: [] },
      byPlugin: [],
      shadowed: [],
      unknown: [],
      unavailable: '',
    },
  })

  assert.match(text, /范围判断：在范围内/)
  assert.match(text, /当前版本不在清单里：按能力探测运行/)
  assert.match(text, /结论：能力齐全/)
})

test('能力齐全时说可以正常用', () => {
  const text = formatDoctorReport({
    version: '0.2.3-alpha.2',
    expected: '>=0.2.3-alpha.2 <0.3.0',
    workspace: 'D:\\demo',
    projects: [],
    capabilities: [{ name: 'commands.register', ok: true }],
    config: { snapshot: 'off', evidenceTypes: ['test'] },
    git: { ok: false, note: '找不到 git' },
    skills: {
      flow: { original: [], alias: [] },
      standalone: { original: [], alias: [] },
      byPlugin: [],
      shadowed: [],
      unknown: [],
      unavailable: '',
    },
  })

  assert.match(text, /结论：能力齐全/)
  assert.match(text, /快照与越界改动检查会跳过/)
})

test('版本超出范围时提示可能缺接口', () => {
  const text = formatDoctorReport({
    version: '0.4.0',
    expected: '>=0.2.3-alpha.2 <0.3.0',
    workspace: 'D:\\demo',
    projects: [],
    capabilities: [{ name: 'commands.register', ok: true }],
    config: { snapshot: 'files', evidenceTypes: ['test'] },
    git: { ok: true, note: 'ok' },
    skills: {
      flow: { original: [], alias: [] },
      standalone: { original: [], alias: [] },
      byPlugin: [],
      shadowed: [],
      unknown: [],
      unavailable: '',
    },
  })

  assert.match(text, /不在范围内 —— 可能缺接口/)
})

test('rc.4 的优先级：插件 runtime 原名胜出时，不再误报被本机同名技能盖住', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'project_manager-doctor-'))
  try {
    const { winners, contents } = ownWinners()
    const { skills, calls } = fakeRegistry({ winners, contents })
    const ctx = {
      get: (key) => (key === 'skills' ? skills : undefined),
      workingDirectory: { ensure: async () => dir },
    }

    const diagnosis = await diagnoseSkillShadowing(ctx, { workspace: dir })
    assert.deepEqual(diagnosis.byPlugin, FLOW_NAMES, '三个流程原名都由插件注册的 runtime 条目胜出')
    assert.deepEqual(diagnosis.shadowed, [], '不能把插件自己的 modelInvocable:false 条目当成被盖住')
    assert.deepEqual(diagnosis.unknown, [])
    assert.equal(diagnosis.unavailable, '')
    assert.deepEqual(calls.list.at(-1), { cwd: dir }, '工作区要交给注册表，项目级同名技能才看得见')
    assert.deepEqual(
      calls.get,
      FLOW_NAMES.map((name) => [name, { cwd: dir }]),
      'runtime 胜出时要在同一个工作区上下文里回读正文确认是插件注册的那份',
    )

    const text = reportWithSkills({
      flow: FLOW_FACTS,
      standalone: NO_STANDALONE,
      byPlugin: diagnosis.byPlugin,
      shadowed: diagnosis.shadowed,
      unknown: diagnosis.unknown,
      unavailable: diagnosis.unavailable,
    })
    assert.match(text, /同名优先级：插件 runtime 注册的 wayfinder、to-spec、to-tickets 胜出/)
    assert.doesNotMatch(text, /同名技能原名被别的条目盖住/)
    assert.doesNotMatch(text, /被本机同名技能盖住/)

    // 真实装配路径（doctorFacts → formatDoctorReport）也说同一套话。
    const assembled = await doctorReportForWorkspace(ctx, dir, {
      snapshotMode: 'files',
      evidenceTypes: ['test'],
    })
    assert.match(assembled, /同名优先级：插件 runtime 注册的 wayfinder、to-spec、to-tickets 胜出/)
    assert.doesNotMatch(assembled, /被本机同名技能盖住/)

    // 裸 /manager 的提示同样不再误报。
    const entry = await bootstrap(ctx, { agent: { id: 'doctor-runtime-wins' } })
    assert.equal(entry.kind, 'success')
    assert.doesNotMatch(entry.text, /注意：/)
    assert.doesNotMatch(entry.text, /盖住/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('确有同名条目比插件注册更优先时，仍指出被哪个来源 / 条目盖住', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'project_manager-doctor-'))
  try {
    const { winners, contents } = ownWinners()
    const path = '/home/me/.agents/skills/wayfinder/SKILL.md'
    winners.wayfinder = {
      description: '本机装的 wayfinder',
      invocation: { modelInvocable: false, userInvocable: true },
      source: 'user-agents',
      provider: 'filesystem',
      path,
    }
    const { skills } = fakeRegistry({ winners, contents })
    const ctx = {
      get: (key) => (key === 'skills' ? skills : undefined),
      workingDirectory: { ensure: async () => dir },
    }

    const diagnosis = await diagnoseSkillShadowing(ctx, { workspace: dir })
    assert.deepEqual(diagnosis.byPlugin, ['to-spec', 'to-tickets'])
    assert.deepEqual(diagnosis.shadowed, [
      { name: 'wayfinder', source: 'user-agents', provider: 'filesystem', path },
    ])
    assert.deepEqual(diagnosis.unknown, [])

    const text = reportWithSkills({
      flow: FLOW_FACTS,
      standalone: NO_STANDALONE,
      byPlugin: diagnosis.byPlugin,
      shadowed: diagnosis.shadowed,
      unknown: diagnosis.unknown,
      unavailable: diagnosis.unavailable,
    })
    assert.ok(
      text.includes(
        `同名技能原名被别的条目盖住：wayfinder（来源：user-agents，provider=filesystem，${path}）`,
      ),
      text,
    )
    assert.match(text, /模型调不到插件注册的原名，流程正文走 manager_flow_skill/)
    assert.match(text, /同名优先级：插件 runtime 注册的 to-spec、to-tickets 胜出/)
    assert.doesNotMatch(text, /被本机同名技能盖住/)

    const entry = await bootstrap(ctx, { agent: { id: 'doctor-shadowed' } })
    assert.match(entry.text, /插件注册的流程技能原名被别的同名条目盖住/)
    assert.ok(entry.text.includes(`wayfinder（来源：user-agents，provider=filesystem，${path}）`))
    assert.doesNotMatch(entry.text, /本机 ~\/\.agents\/skills\/ 里已装同名技能/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('同名优先级判断不了时不下结论：缺 provider/source、缺正文、读不到注册表', async () => {
  const { winners, contents } = ownWinners()

  // 有同名条目，但注册表没给出 provider：判断不了是谁的条目。
  const noProvider = fakeRegistry({
    winners: {
      wayfinder: {
        description: '来源不明的 wayfinder',
        invocation: { modelInvocable: false, userInvocable: true },
        source: 'user-agents',
      },
    },
    contents,
  })
  let diagnosis = await diagnoseSkillShadowing({
    get: (key) => (key === 'skills' ? noProvider.skills : undefined),
  })
  assert.deepEqual(diagnosis.shadowed, [])
  assert.deepEqual(diagnosis.byPlugin, [])
  assert.equal(diagnosis.unknown.length, 1)
  assert.equal(diagnosis.unknown[0].name, 'wayfinder')
  assert.match(diagnosis.unknown[0].reason, /provider \/ source/)

  let text = reportWithSkills({
    flow: FLOW_FACTS,
    standalone: NO_STANDALONE,
    byPlugin: diagnosis.byPlugin,
    shadowed: diagnosis.shadowed,
    unknown: diagnosis.unknown,
    unavailable: diagnosis.unavailable,
  })
  assert.match(text, /同名技能优先级判断不了：wayfinder（注册表条目没给出 provider \/ source）/)
  assert.doesNotMatch(text, /同名技能原名被别的条目盖住/)
  assert.doesNotMatch(text, /被本机同名技能盖住/)

  // 胜出的是 runtime 条目，但拿不到正文确认是不是插件注册的那份：不猜。
  const noGet = fakeRegistry({ winners, contents, get: false })
  diagnosis = await diagnoseSkillShadowing({
    get: (key) => (key === 'skills' ? noGet.skills : undefined),
  })
  assert.deepEqual(diagnosis.shadowed, [])
  assert.deepEqual(diagnosis.byPlugin, [])
  assert.equal(diagnosis.unknown.length, FLOW_NAMES.length)
  assert.match(diagnosis.unknown[0].reason, /拿不到胜出条目的正文/)

  // 注册表整个读不到：如实说判断不了。
  diagnosis = await diagnoseSkillShadowing({ get: () => undefined })
  assert.equal(diagnosis.unavailable, 'skills.list 不可用')
  assert.deepEqual(diagnosis.shadowed, [])
  assert.deepEqual(diagnosis.byPlugin, [])
  text = reportWithSkills({
    flow: FLOW_FACTS,
    standalone: NO_STANDALONE,
    byPlugin: diagnosis.byPlugin,
    shadowed: diagnosis.shadowed,
    unknown: diagnosis.unknown,
    unavailable: diagnosis.unavailable,
  })
  assert.match(text, /同名技能优先级判断不了：skills\.list 不可用 —— 不作「被盖住」的判断/)
})

test('胜出的是另一个来源的 runtime 条目时报告被盖住；来源相同但正文对不上时不下结论', async () => {
  const { winners, contents } = ownWinners()
  winners.wayfinder = {
    ...winners.wayfinder,
    source: 'custom',
    provider: 'runtime',
  }
  contents.wayfinder = '另一个插件注册的 wayfinder 正文'
  const { skills } = fakeRegistry({ winners, contents })

  const diagnosis = await diagnoseSkillShadowing({
    get: (key) => (key === 'skills' ? skills : undefined),
  })
  assert.deepEqual(diagnosis.byPlugin, ['to-spec', 'to-tickets'])
  assert.deepEqual(diagnosis.shadowed, [
    { name: 'wayfinder', source: 'custom', provider: 'runtime' },
  ])
  assert.deepEqual(diagnosis.unknown, [])

  const text = reportWithSkills({
    flow: FLOW_FACTS,
    standalone: NO_STANDALONE,
    byPlugin: diagnosis.byPlugin,
    shadowed: diagnosis.shadowed,
    unknown: diagnosis.unknown,
    unavailable: diagnosis.unavailable,
  })
  assert.ok(
    text.includes('同名技能原名被别的条目盖住：wayfinder（来源：custom，provider=runtime）'),
    text,
  )
  assert.doesNotMatch(text, /被本机同名技能盖住/)

  // 来源与插件一致但正文对不上：分不清是别的条目还是插件启动时注册的旧正文，不猜。
  const stale = ownWinners()
  stale.contents.wayfinder = '插件启动后本地改过的 wayfinder 正文'
  const sameSource = fakeRegistry({ winners: stale.winners, contents: stale.contents })
  const ambiguous = await diagnoseSkillShadowing({
    get: (key) => (key === 'skills' ? sameSource.skills : undefined),
  })
  assert.deepEqual(ambiguous.byPlugin, ['to-spec', 'to-tickets'])
  assert.deepEqual(ambiguous.shadowed, [])
  assert.equal(ambiguous.unknown.length, 1)
  assert.equal(ambiguous.unknown[0].name, 'wayfinder')
  assert.match(ambiguous.unknown[0].reason, /正文与当前插件注册的不一致/)

  const ambiguousText = reportWithSkills({
    flow: FLOW_FACTS,
    standalone: NO_STANDALONE,
    byPlugin: ambiguous.byPlugin,
    shadowed: ambiguous.shadowed,
    unknown: ambiguous.unknown,
    unavailable: ambiguous.unavailable,
  })
  assert.match(ambiguousText, /同名技能优先级判断不了：wayfinder（runtime 条目的正文与当前插件注册的不一致/)
  assert.doesNotMatch(ambiguousText, /同名技能原名被别的条目盖住/)
  assert.doesNotMatch(ambiguousText, /被本机同名技能盖住/)
})

test('同名诊断：缺 source、list 抛错或返回非数组、读正文抛错都归为判断不了', async () => {
  const { winners, contents } = ownWinners()

  // 有同名条目、有 provider，但缺 source：归属不明。
  const noSource = fakeRegistry({
    winners: {
      wayfinder: {
        description: '来源不明的 wayfinder',
        provider: 'filesystem',
        source: undefined,
      },
    },
    contents,
  })
  let diagnosis = await diagnoseSkillShadowing({
    get: (key) => (key === 'skills' ? noSource.skills : undefined),
  })
  assert.deepEqual(diagnosis.shadowed, [])
  assert.deepEqual(diagnosis.byPlugin, [])
  assert.equal(diagnosis.unknown.length, 1)
  assert.equal(diagnosis.unknown[0].name, 'wayfinder')
  assert.match(diagnosis.unknown[0].reason, /provider \/ source/)

  // skills.list 抛错：读不到注册表，不猜。
  const listThrows = {
    list: async () => {
      throw new Error('注册表暂时读不到')
    },
  }
  diagnosis = await diagnoseSkillShadowing({
    get: (key) => (key === 'skills' ? listThrows : undefined),
  })
  assert.equal(diagnosis.unavailable, 'skills.list 调用失败：注册表暂时读不到')
  assert.deepEqual(diagnosis.shadowed, [])
  assert.deepEqual(diagnosis.byPlugin, [])
  assert.deepEqual(diagnosis.unknown, [])

  // skills.list 返回的不是条目数组：同样判断不了。
  const listNotArray = { list: async () => ({ skills: [] }) }
  diagnosis = await diagnoseSkillShadowing({
    get: (key) => (key === 'skills' ? listNotArray : undefined),
  })
  assert.equal(diagnosis.unavailable, 'skills.list 没有返回条目列表')
  assert.deepEqual(diagnosis.shadowed, [])
  assert.deepEqual(diagnosis.byPlugin, [])

  // 胜出的是 runtime 条目，但 skills.get 抛错：确认不了是不是插件那份。
  const getThrows = {
    list: async () => Object.entries(winners).map(([name, entry]) => ({ name, ...entry })),
    get: async () => {
      throw new Error('正文读取失败')
    },
  }
  diagnosis = await diagnoseSkillShadowing({
    get: (key) => (key === 'skills' ? getThrows : undefined),
  })
  assert.deepEqual(diagnosis.shadowed, [])
  assert.deepEqual(diagnosis.byPlugin, [])
  assert.equal(diagnosis.unknown.length, FLOW_NAMES.length)
  assert.match(diagnosis.unknown[0].reason, /拿不到胜出条目的正文/)
})

test('修诊断不改注册：流程技能六个条目仍是原名 + 别名，都只给用户', () => {
  const registrations = flowSkillRegistrations()
  assert.deepEqual(
    registrations.map((item) => item.name),
    [
      'wayfinder',
      'project-manager-wayfinder',
      'to-spec',
      'project-manager-spec',
      'to-tickets',
      'project-manager-tickets',
    ],
  )

  for (let index = 0; index < registrations.length; index += 2) {
    const original = registrations[index]
    const alias = registrations[index + 1]
    assert.equal(original.invocation.modelInvocable, false, '原名仍对模型不可调用')
    assert.equal(alias.invocation.modelInvocable, false, '别名也只给用户')
    assert.equal(original.invocation.userInvocable, true)
    assert.equal(alias.invocation.userInvocable, true)
    assert.ok(['local', 'bundled'].includes(original.source), '正文来源仍只有本地 / 自带两种')
    assert.equal(alias.source, original.source, '别名与原名同源')
    assert.equal(alias.content, original.content, '别名与原名同一份正文')
  }
})
