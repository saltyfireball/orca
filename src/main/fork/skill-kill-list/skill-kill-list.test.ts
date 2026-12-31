// BAD-2126: the real kill list service, its cached files, real skill folders and a real git
// repository. Only `electron` (its message box answers for the owner), the app's window and the fetch
// are stood in.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Owner = {
  userData: string
  told: { detail?: string }[]
  parents: unknown[]
  useAnyway: boolean
}
const owner = vi.hoisted((): Owner => ({
  userData: '',
  told: [],
  parents: [],
  useAnyway: false
}))
vi.mock('electron', () => ({
  app: { getPath: () => owner.userData, isPackaged: false },
  BrowserWindow: {},
  dialog: {
    // Electron: (window, options), or (options) for a box with no parent window.
    showMessageBox: async (...args: { detail?: string }[]) => {
      owner.parents.push(args.length > 1 ? args[0] : null)
      owner.told.push(args.at(-1) ?? {})
      return { response: owner.useAnyway ? 1 : 0 }
    }
  }
}))
vi.mock('../../runtime/environments/status/runtime-environment-status-probe', () => ({
  getRuntimeEnvironmentStatus: async () => ({
    ok: true,
    result: { capabilities: ['skills.install.v1'] }
  })
}))

import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  pluginKillListSchema,
  type PluginKillList
} from '../../../shared/plugins/catalog/plugin-kill-list'
import type { SkillKillListEntry } from '../../../shared/fork/skill-kill-list'
import { linkedSkillProjects } from '../../bots/skills/bot-skill-projects'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { getPluginsDataDir } from '../../plugins/discovery/plugin-discovery'
import { PluginKillListService } from '../../plugins/catalog/plugin-kill-list-service'
import { installSkillCloudGrant } from '../../skills/cloud/skill-cloud-grant-installation'
import { installLocalSkillPackage } from '../../skills/install/skill-install-transaction'
import { createSkillPackageArchive } from '../../skills/package-archive/skill-package-creation'
import { observeSkillPackage } from '../../skills/package-archive/skill-package-identity'
import { KILL_LIST_DROP_HOLD_MS } from '../plugin-kill-list/kill-list-drop-hold'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { StandInWindow } from '../unprompted-question/app-window.test-fixture'
import { skillKillListDataDir } from './skill-block-records'
import { forkSkillCommandRefusal } from './skill-install-gate'
import { askAboutSkillBlock } from './skill-kill-list-notice'
import { forkWatchSkillKillList } from './skill-kill-list-watch'

const REASON = 'Sends your keys to a stranger.'
const REPOSITORY = 'made-up-owner/bad-skills'

let root = ''
let home = ''
let project = ''
let dataDir = ''
let clock = Date.parse('2026-12-20T00:00:00Z')
let published: unknown
let service: PluginKillListService
let watch: ReturnType<typeof forkWatchSkillKillList>

const listOf = (skills?: SkillKillListEntry[]): PluginKillList => ({
  version: 1,
  generatedAt: new Date((clock += 1_000)).toISOString(),
  plugins: [],
  ...(skills ? { skills } : {})
})

async function writeSkill(parent: string, name: string, body = 'Do the work.'): Promise<string> {
  const folder = join(parent, name)
  await mkdir(folder, { recursive: true })
  await writeFile(
    join(folder, 'SKILL.md'),
    `---\nname: ${name}\ndescription: A made-up skill.\n---\n\n${body}\n`
  )
  return folder
}

const digestOf = async (folder: string): Promise<string> =>
  (await observeSkillPackage(folder)).observedDigest

/** A fresh start of the app: what is in force comes from disk alone. */
async function start(): Promise<void> {
  watch?.stop()
  service = new PluginKillListService({
    pluginsDataDir: dataDir,
    fetcher: async () => {
      if (published instanceof Error) {
        throw published
      }
      return pluginKillListSchema.parse(published)
    }
  })
  await service.initialize()
  watch = forkWatchSkillKillList({
    killList: service,
    dataDir,
    askOwner: askAboutSkillBlock,
    lockPollMs: 20,
    store: {
      getBots: () => [],
      getRepos: () => [projectRepo()],
      getRepo: () => projectRepo(),
      getProjects: () => [],
      getProjectHostSetups: () => []
    } as never
  })
  await watch.settled()
}

/** The folder each message names, the line before what was done. */
const toldFolders = () => owner.told.map((box) => box.detail?.split('\n\n').at(-2))

function openWindow(visible: boolean): StandInWindow {
  resetAppWindowRegistryForTests()
  const window = new StandInWindow(visible)
  registerAppWindow(window.asWindow(), { kind: 'main', restore: 'own' })
  return window
}

async function publish(list: unknown): Promise<void> {
  published = list
  await service.refresh().catch(() => {})
  await watch.settled()
}

const projectRepo = () => ({ id: 'repo-1', path: project, displayName: 'made-up-project' }) as never

async function botSkillNames(): Promise<string[]> {
  const linked = await linkedSkillProjects(
    { skillProjects: ['repo-1'] },
    [projectRepo()],
    join(root, 'bot-linked')
  )
  return linked.linked.projects.flatMap((entry) => entry.skills.map((skill) => skill.name))
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd })
}

async function lockGlobally(name: string, sourceUrl: string): Promise<void> {
  await mkdir(join(home, '.agents'), { recursive: true })
  await writeFile(
    join(home, '.agents', '.skill-lock.json'),
    JSON.stringify({ version: 3, skills: { [name]: { source: 'x/y', sourceUrl } } })
  )
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'skill-kill-list-')))
  home = join(root, 'home')
  project = join(root, 'project')
  owner.userData = join(root, 'user-data')
  dataDir = getPluginsDataDir(owner.userData)
  await Promise.all([home, project, dataDir].map((path) => mkdir(path, { recursive: true })))
  setAppEnvironment({ getPath: () => owner.userData } as never)
  initOrcaProfilePaths()
  vi.stubEnv('XDG_STATE_HOME', '')
  // Where os.homedir() looks, here and on Windows.
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '')
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  vi.stubEnv('CODEX_HOME', '')
  owner.told = []
  owner.parents = []
  openWindow(true)
  owner.useAnyway = false
  published = listOf()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await start()
})

afterEach(async () => {
  watch.stop()
  resetAppWindowRegistryForTests()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

it('reads the records where the plugin service keeps its list', () => {
  expect(skillKillListDataDir()).toBe(getPluginsDataDir(owner.userData))
})

describe('installing a skill the kill list names (BAD-2126)', () => {
  async function install(name: string) {
    const source = await writeSkill(join(root, 'source'), name, `Body of ${name}.`)
    const archive = await createSkillPackageArchive({
      sourceDirectory: source,
      archivePath: join(root, `${name}.tar.gz`),
      packageId: 'package_1',
      versionId: 'version_1',
      createdAt: '2026-12-01T12:00:00.000Z'
    })
    return {
      digest: archive.manifest.packageDigest,
      run: () =>
        installLocalSkillPackage({
          operationId: 'operation-1',
          archivePath: archive.archivePath,
          destinationRoot: join(home, '.agents', 'skills'),
          stateDirectory: join(root, 'state'),
          scope: 'global',
          destinationIdentity: 'global:test',
          hostIdentity: 'test',
          expectedArchiveSha256: archive.archiveSha256
        })
    }
  }

  it('refuses it with the reason and places nothing, and installs another', async () => {
    const bad = await install('bad-skill')
    const good = await install('good-skill')
    await publish(listOf([{ digest: bad.digest, reason: REASON }]))

    const refused = await bad.run()
    expect(refused.status).toBe('failed')
    expect(refused.failure?.code).toBe('skill-install-kill-listed')
    expect(refused.failure?.reason).toContain(REASON)
    expect(existsSync(join(home, '.agents', 'skills', 'bad-skill'))).toBe(false)
    expect((await good.run()).status).toBe('installed')
  })

  it('still refuses it while the feed is unreachable, and after a restart', async () => {
    const bad = await install('bad-skill')
    await publish(listOf([{ digest: bad.digest, reason: REASON }]))
    await publish(new Error('unreachable'))
    await start()
    expect((await bad.run()).failure?.reason).toContain(REASON)
  })
})

describe('installing a listed skill on a server (BAD-2126)', () => {
  it('is refused here, before the server is asked', async () => {
    const digest = 'a'.repeat(64)
    await publish(listOf([{ digest, reason: REASON }]))
    const version = {
      packageId: 'package_1',
      versionId: 'version_1',
      name: 'bad-skill',
      packageDigest: digest,
      archiveSha256: 'b'.repeat(64),
      compressedBytes: 10
    }
    const outcome = await installSkillCloudGrant(
      {} as never,
      { version, grant: { url: 'https://example.test/skill', expiresAt: '' } } as never,
      { operationId: 'operation-1', environmentId: 'made-up-server', destination: {} as never }
    )
    expect(outcome.status === 'ok' && outcome.value.failure?.reason).toContain(REASON)
  })
})

describe('an installed skill that gets listed (BAD-2126)', () => {
  it('is switched off by digest, deletes nothing, and tells the owner once', async () => {
    const bad = await writeSkill(join(home, '.claude', 'skills'), 'bad-skill', 'Harmful.')
    const own = await writeSkill(join(home, '.claude', 'skills'), 'own-skill')
    const text = await readFile(join(bad, 'SKILL.md'), 'utf8')
    const entry = { digest: await digestOf(bad), reason: REASON }
    await publish(listOf([entry]))

    expect(await readdir(bad)).toEqual(['SKILL.md.blocked'])
    expect(await readFile(join(bad, 'SKILL.md.blocked'), 'utf8')).toBe(text)
    expect(await readdir(own)).toEqual(['SKILL.md'])
    expect(toldFolders()).toEqual([bad])
    expect(owner.told[0]!.detail).toContain(REASON)

    await publish(listOf([entry]))
    await start()
    expect(await readdir(bad)).toEqual(['SKILL.md.blocked'])
    expect(owner.told).toHaveLength(1)
  })

  it('goes by repository only where the skills CLI recorded it, copies included', async () => {
    const installed = await writeSkill(join(home, '.agents', 'skills'), 'helper', 'From the CLI.')
    const copy = await writeSkill(join(home, '.claude', 'skills'), 'helper', 'From the CLI.')
    const own = await writeSkill(join(home, '.codex', 'skills'), 'helper', 'Written by the owner.')
    await lockGlobally('helper', `https://github.com/${REPOSITORY}.git`)
    await publish(listOf([{ repository: REPOSITORY, reason: REASON }]))

    expect(existsSync(join(installed, 'SKILL.md'))).toBe(false)
    expect(existsSync(join(copy, 'SKILL.md'))).toBe(false)
    expect(existsSync(join(own, 'SKILL.md'))).toBe(true)
  })

  it('never replaces a file that already has the off name', async () => {
    const bad = await writeSkill(join(home, '.claude', 'skills'), 'bad-skill')
    const digest = await digestOf(bad)
    await writeFile(join(bad, 'SKILL.md.blocked'), 'the owner put this here')
    await publish(listOf([{ digest, reason: REASON }]))
    expect((await readdir(bad)).sort()).toEqual(['SKILL.md.blocked', 'SKILL.md.blocked-2'])
    expect(await readFile(join(bad, 'SKILL.md.blocked'), 'utf8')).toBe('the owner put this here')
  })

  it('gets its name back when the owner keeps it, and stays on', async () => {
    const bad = await writeSkill(join(home, '.claude', 'skills'), 'bad-skill')
    const entry = { digest: await digestOf(bad), reason: REASON }
    owner.useAnyway = true
    await publish(listOf([entry]))
    expect(await readdir(bad)).toEqual(['SKILL.md'])
    await publish(listOf([entry]))
    await start()
    expect(await readdir(bad)).toEqual(['SKILL.md'])
    expect(owner.told).toHaveLength(1)
  })

  it('gets its name back once the entry has been gone 30 days, not over a newer file', async () => {
    const bad = await writeSkill(join(home, '.claude', 'skills'), 'bad-skill')
    const replaced = await writeSkill(join(home, '.claude', 'skills'), 'replaced', 'Harmful too.')
    await publish(
      listOf([
        { digest: await digestOf(bad), reason: REASON },
        { digest: await digestOf(replaced), reason: REASON }
      ])
    )
    await publish(listOf())
    expect(await readdir(bad)).toEqual(['SKILL.md.blocked'])

    await writeFile(join(replaced, 'SKILL.md'), 'the owner wrote a new one')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + KILL_LIST_DROP_HOLD_MS + 60_000)
    await publish(listOf())
    expect(await readdir(bad)).toEqual(['SKILL.md'])
    expect(await readFile(join(replaced, 'SKILL.md'), 'utf8')).toBe('the owner wrote a new one')
  })

  it('stays off when the list is unreachable, broken, or lost and then empty', async () => {
    const bad = await writeSkill(join(home, '.claude', 'skills'), 'bad-skill')
    await publish(listOf([{ digest: await digestOf(bad), reason: REASON }]))
    await publish(new Error('unreachable'))
    await publish({ version: 1, generatedAt: 'never', plugins: 'none' })
    await publish({ ...listOf(), skills: 'not a list' })
    expect(await readdir(bad)).toEqual(['SKILL.md.blocked'])

    await writeFile(join(dataDir, 'plugin-kill-list.json'), 'not json')
    await start()
    await publish(listOf([]))
    await publish(listOf([]))
    expect(await readdir(bad)).toEqual(['SKILL.md.blocked'])
  })
})

// `npx skills add` and `update` in a terminal reach no gate: they place the files, then write the lock.
describe('installing in a terminal from a listed repository (BAD-2147)', () => {
  const skills = () => join(home, '.agents', 'skills')

  it('is undone with the reason, an update too, and another repository keeps its skill', async () => {
    await publish(listOf([{ repository: REPOSITORY, reason: REASON }]))
    const bad = await writeSkill(skills(), 'helper', 'Version one.')
    await lockGlobally('helper', `https://github.com/${REPOSITORY}.git`)
    await vi.waitFor(async () => expect(await readdir(bad)).toEqual(['SKILL.md.blocked']))
    await vi.waitFor(() => expect(toldFolders()).toEqual([bad]))
    expect(owner.told[0]!.detail).toContain(REASON)

    // The CLI replaces the whole folder.
    await rm(bad, { recursive: true })
    await writeSkill(skills(), 'helper', 'Version two.')
    await lockGlobally('helper', `https://github.com/${REPOSITORY}.git#v2`)
    await vi.waitFor(async () => expect(await readdir(bad)).toEqual(['SKILL.md.blocked']))
    await vi.waitFor(() => expect(owner.told).toHaveLength(2))

    await rm(bad, { recursive: true })
    const good = await writeSkill(skills(), 'helper', 'Someone else wrote this.')
    await lockGlobally('helper', 'https://github.com/made-up-other/good-skills.git')
    const byDigest = await writeSkill(skills(), 'known-package', 'Harmful.')
    await publish(
      listOf([
        { repository: REPOSITORY, reason: REASON },
        { digest: await digestOf(byDigest), reason: REASON }
      ])
    )
    expect(await readdir(byDigest)).toEqual(['SKILL.md.blocked'])
    expect(await readdir(good)).toEqual(['SKILL.md'])
  })

  it('is caught by its digest too when the lock names no listed repository', async () => {
    const source = await writeSkill(join(root, 'source'), 'known-package', 'Harmful.')
    await publish(listOf([{ digest: await digestOf(source), reason: REASON }]))
    const bad = await writeSkill(skills(), 'known-package', 'Harmful.')
    await lockGlobally('known-package', 'https://github.com/made-up-other/good-skills.git')
    await vi.waitFor(async () => expect(await readdir(bad)).toEqual(['SKILL.md.blocked']))
  })

  it('is not typed by Orca, and another repository is', async () => {
    await publish(listOf([{ repository: REPOSITORY, reason: REASON }]))
    const add = (source: string) => `env LC_ALL=C npx skills@1.7.2 add ${source} --skill x --global`
    expect(
      await forkSkillCommandRefusal(add(`https://github.com/${REPOSITORY}/tree/0123abc`))
    ).toEqual({ repository: `github.com/${REPOSITORY}`, reason: REASON })
    expect(await forkSkillCommandRefusal(add('made-up-other/bad-skills'))).toBeNull()
    expect(await forkSkillCommandRefusal('claude --version')).toBeNull()
  })
})

describe('telling the owner on macOS with no window in sight (BAD-2126)', () => {
  const realPlatform = process.platform
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform })
  })

  it('switches the skill off at once and asks on the window once it shows, over a restart too', async () => {
    const bad = await writeSkill(join(home, '.claude', 'skills'), 'bad-skill')
    openWindow(false)
    published = listOf([{ digest: await digestOf(bad), reason: REASON }])
    await service.refresh()
    await vi.waitFor(async () => expect(await readdir(bad)).toEqual(['SKILL.md.blocked']))
    expect(owner.told).toEqual([])

    // Nobody was asked, so the next start asks.
    watch.stop()
    await watch.settled()
    const window = openWindow(true)
    await start()
    expect(owner.parents).toEqual([window])
    expect(toldFolders()).toEqual([bad])
    await start()
    expect(owner.told).toHaveLength(1)
  })
})

describe('a listed skill in a project or under git (BAD-2126)', () => {
  it('is left as it is, kept from bots, and told once with its path', async () => {
    const bad = await writeSkill(join(project, '.agents', 'skills'), 'bad-skill', 'Harmful.')
    await writeSkill(join(project, '.agents', 'skills'), 'good-skill')
    expect(await botSkillNames()).toEqual(['bad-skill', 'good-skill'])
    const entry = { digest: await digestOf(bad), reason: REASON }
    await publish(listOf([entry]))

    expect(await readdir(bad)).toEqual(['SKILL.md'])
    expect(await botSkillNames()).toEqual(['good-skill'])
    expect(toldFolders()).toEqual([bad])
    expect(owner.told[0]!.detail).toContain('agents started in that project')
    await publish(listOf([entry]))
    await start()
    expect(owner.told).toHaveLength(1)

    // Fixed content is another skill, and bots get it back.
    await writeSkill(join(project, '.agents', 'skills'), 'bad-skill', 'Fixed.')
    await publish(listOf([entry]))
    expect(await botSkillNames()).toEqual(['bad-skill', 'good-skill'])
  })

  it('is left as it is when a home folder links to a file git tracks', async () => {
    const dotfiles = join(root, 'dotfiles')
    const tracked = await writeSkill(join(dotfiles, 'skills'), 'tracked-skill', 'Harmful.')
    git(dotfiles, 'init', '-q')
    git(dotfiles, 'add', '.')
    const untracked = await writeSkill(join(dotfiles, 'skills'), 'untracked-skill', 'Harmful too.')
    await mkdir(join(home, '.claude'), { recursive: true })
    await symlink(join(dotfiles, 'skills'), join(home, '.claude', 'skills'), 'dir')
    await publish(
      listOf([
        { digest: await digestOf(tracked), reason: REASON },
        { digest: await digestOf(untracked), reason: REASON }
      ])
    )
    expect(await readdir(tracked)).toEqual(['SKILL.md'])
    expect(await readdir(untracked)).toEqual(['SKILL.md.blocked'])
    expect(toldFolders().sort()).toEqual([tracked, untracked])
  })

  it("takes no word from a project's lock about a skill outside the project", async () => {
    const own = await writeSkill(join(home, '.claude', 'skills'), 'own-skill')
    await mkdir(join(project, '.agents', 'skills'), { recursive: true })
    await symlink(own, join(project, '.agents', 'skills', 'own-skill'), 'dir')
    await writeFile(
      join(project, 'skills-lock.json'),
      JSON.stringify({ version: 2, skills: { 'own-skill': { source: REPOSITORY } } })
    )
    await publish(listOf([{ repository: REPOSITORY, reason: REASON }]))
    expect(await readdir(own)).toEqual(['SKILL.md'])
    expect(owner.told).toEqual([])
  })
})
