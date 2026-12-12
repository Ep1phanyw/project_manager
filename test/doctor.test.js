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
import { createSessionArming, describeArming } from '../lib/host.js'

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
      shadowed: ['wayfinder'],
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
  assert.match(text, /被本机同名技能盖住：wayfinder/)
  assert.match(text, /结论：缺子对话能力/)
  assert.match(text, /本环境跑不了项目/)
})

test('已验证清单包含 0.3.0-rc.1：升级后的自检认得出这个版本', () => {
  assert.ok(VERIFIED_VERSIONS.includes('0.2.3-alpha.2'), '老版本仍算已验证')
  assert.ok(VERIFIED_VERSIONS.includes('0.3.0-rc.1'), '0.3.0-rc.1 是实测过的版本')

  const text = formatDoctorReport({
    version: '0.3.0-rc.1',
    expected: '>=0.2.3-alpha.2 <0.4.0',
    workspace: 'D:\\demo',
    projects: [],
    capabilities: [],
    config: { snapshot: 'files', evidenceTypes: ['test'] },
    git: { ok: true, note: 'git version 2.51.0' },
    skills: {
      flow: { original: [], alias: [] },
      standalone: { original: [], alias: [] },
      shadowed: [],
    },
  })

  assert.match(text, /DSH 版本：0\.3\.0-rc\.1/)
  assert.match(text, /范围判断：在范围内/)
  assert.match(text, /已验证清单：.*当前版本在清单里/)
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
    skills: { flow: { original: [], alias: [] }, standalone: { original: [], alias: [] }, shadowed: [] },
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
    skills: { flow: { original: [], alias: [] }, standalone: { original: [], alias: [] }, shadowed: [] },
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
    skills: { flow: { original: [], alias: [] }, standalone: { original: [], alias: [] }, shadowed: [] },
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
    skills: { flow: { original: [], alias: [] }, standalone: { original: [], alias: [] }, shadowed: [] },
  })

  assert.match(text, /不在范围内 —— 可能缺接口/)
})
