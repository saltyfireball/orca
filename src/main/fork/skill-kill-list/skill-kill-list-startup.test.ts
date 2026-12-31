// BAD-2126: the app's own plugin startup hands the cached kill list to the skill pass.
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const userData = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({
  app: {
    getPath: () => userData.path,
    getAppPath: () => userData.path,
    getVersion: () => '1.4.311001',
    isPackaged: false
  },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showMessageBox: async () => ({ response: 0 }) },
  net: { isOnline: () => false },
  protocol: { handle: () => {}, unhandle: () => {}, isProtocolHandled: () => false },
  session: { defaultSession: { protocol: { handle: () => {}, unhandle: () => {} } } }
}))

import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { observeSkillPackage } from '../../skills/package-archive/skill-package-identity'
import { initializeMainProcessPlugins } from '../../startup/plugin-startup/main-process-plugins'

let root = ''

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'skill-kill-startup-')))
  userData.path = join(root, 'user-data')
  vi.stubEnv('HOME', join(root, 'home'))
  vi.stubEnv('USERPROFILE', join(root, 'home'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '1')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // Startup's background probes ask more of it than the data folder.
  setAppEnvironment({
    getPath: () => userData.path,
    getAppPath: () => userData.path,
    getVersion: () => '1.4.311001',
    isPackaged: () => false,
    getAppMetrics: () => []
  } as never)
  initOrcaProfilePaths()
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

it('switches a listed skill off when the app starts', async () => {
  const skill = join(root, 'home', '.claude', 'skills', 'bad-skill')
  await mkdir(skill, { recursive: true })
  await writeFile(join(skill, 'SKILL.md'), '---\nname: bad-skill\ndescription: Made up.\n---\n')
  await mkdir(join(userData.path, 'plugins-data'), { recursive: true })
  await writeFile(
    join(userData.path, 'plugins-data', 'plugin-kill-list.json'),
    JSON.stringify({
      version: 1,
      generatedAt: '2026-12-20T00:00:00Z',
      plugins: [],
      skills: [{ digest: (await observeSkillPackage(skill)).observedDigest, reason: 'Harmful.' }]
    })
  )
  const store = {
    getSettings: () => ({ pluginSystemEnabled: false }),
    getUI: () => ({}),
    onUIChanged: () => () => {},
    onSettingsChanged: () => () => {},
    getBots: () => [],
    getRepos: () => []
  }
  // The rest of startup may stop on what these stand-ins lack; the skill pass is already queued.
  await initializeMainProcessPlugins(
    { keybindings: {}, runtime: {} } as never,
    store as never,
    {
      userDataPath: userData.path,
      hostVersion: '1.4.311001',
      isPackaged: false,
      bundledPluginRoot: join(root, 'bundled'),
      appPath: userData.path,
      isOnline: () => false,
      setThemeSource: () => {},
      bindShortcutClaims: () => {},
      registerImageHandler: () => () => {}
    } as never
  ).catch(() => {})
  await vi.waitFor(async () => expect(await readdir(skill)).toEqual(['SKILL.md.blocked']))
})
