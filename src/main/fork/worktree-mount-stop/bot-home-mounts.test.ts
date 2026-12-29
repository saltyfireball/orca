// BAD-2117: a real BotController and group delete over real folders and a made-up mount table.
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { BotController } from '../../bots/core/bot-controller'
import { deleteBotGroup } from '../../bots/groups/bot-group-membership'
import type { BotGroupRuntime } from '../../bots/groups/bot-group-runtime'
import { BotGroupStore } from '../../bots/groups/bot-group-store'
import { localBotHomeFilesystem, writeBotHome } from '../../bots/workspaces/bot-home'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { madeUpMounts } from './made-up-mounts.test-fixture'
import type * as MountStop from './worktree-mount-stop'
import { withFlatParts } from '../flat-runtime.test-fixture'

vi.mock('./worktree-mount-stop', async (importOriginal) =>
  (await import('./made-up-mounts.test-fixture')).overMadeUpMounts(
    await importOriginal<typeof MountStop>()
  )
)

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow stubs supply only the fields the deletes read.
const stub = <T>(value: unknown): T => value as T

let botsRoot: string
/** What of the bot or group a delete took apart, in order. */
let taken: string[]

beforeEach(async () => {
  madeUpMounts.points = ['/']
  botsRoot = await realpath(await mkdtemp(join(tmpdir(), 'orca-bot-mounts-')))
  taken = []
})

afterEach(async () => {
  await removeTree(botsRoot)
})

async function homeWithDisk(folder: string): Promise<string> {
  const home = join(botsRoot, folder)
  await mkdir(join(home, 'disk'), { recursive: true })
  await writeFile(join(home, 'disk', 'precious.txt'), 'made-up work')
  return home
}

const store = (bots: Bot[]) => ({
  getBots: () => bots,
  saveBot: () => {},
  updateFolderWorkspace: () => {},
  removeBot: () => taken.push('record'),
  getFolderWorkspaces: () => [{ id: 'fw', folderPath: join(botsRoot, 'other') }],
  getRepos: () => [],
  getProjectGroups: () => [],
  createProjectGroup: () => {},
  getSettings: () => ({}),
  flushPendingOrThrowAsync: async () => {}
})

async function deleteBot(): Promise<{ home: string; run: () => Promise<unknown> }> {
  const bot = stub<Bot>({
    id: 'bot-1',
    name: 'Milo',
    folder: 'milo',
    hostId: 'local',
    agent: 'claude',
    folderWorkspaceId: 'fw',
    members: []
  })
  const home = await homeWithDisk('milo')
  await writeBotHome(localBotHomeFilesystem, home, bot)
  const controller = new BotController(
    stub({
      getStore: () => store([bot]),
      notifyBotsWritten: () => {},
      deleteBotAutomations: async () => taken.push('automations'),
      deleteFolderWorkspace: async () => taken.push('workspace'),
      botsRoot: () => botsRoot,
      slackIconsRoot: () => join(botsRoot, 'icons'),
      filesystem: localBotHomeFilesystem
    })
  )
  return { home, run: () => controller.delete({ botId: 'bot-1', deleteFolder: true }) }
}

async function deleteGroup(): Promise<{ home: string; run: () => Promise<unknown> }> {
  const home = await homeWithDisk('group-crew')
  const groups = new BotGroupStore(new OrchestrationDb(':memory:').db)
  groups.put({
    id: 'grp-1',
    name: 'Crew',
    hostId: 'local',
    revision: 1,
    folder: 'group-crew',
    folderWorkspaceId: 'fw-crew',
    members: [],
    replyMode: { kind: 'mentions' },
    createdAt: 1
  })
  const deleteRows = groups.deleteGroup.bind(groups)
  vi.spyOn(groups, 'deleteGroup').mockImplementation((id) => {
    taken.push('record')
    deleteRows(id)
  })
  const runtime = stub<BotGroupRuntime>({
    store: groups,
    queues: new Map(),
    changed: () => {},
    runtime: withFlatParts({
      deleteFolderWorkspace: async () => taken.push('workspace'),
      requireStore: () => store([]),
      botHomeDeps: { botsRoot: () => botsRoot, filesystem: localBotHomeFilesystem }
    })
  })
  return { home, run: () => deleteBotGroup(runtime, 'grp-1') }
}

describe.each([
  ['a bot', deleteBot],
  ['a bot group', deleteGroup]
])('deleting %s', (_name, prepare) => {
  it('keeps the home and the whole record while a disk is mounted in it, and names the mount', async () => {
    const { home, run } = await prepare()
    madeUpMounts.points = ['/', join(home, 'disk')]
    await expect(run()).rejects.toThrow(join(home, 'disk'))
    expect(existsSync(join(home, 'disk', 'precious.txt'))).toBe(true)
    expect(taken).toEqual([])
  })

  it('keeps both when the mount table cannot be read', async () => {
    const { home, run } = await prepare()
    madeUpMounts.points = null
    await expect(run()).rejects.toThrow(/could not read the mount table/)
    expect(existsSync(home)).toBe(true)
    expect(taken).toEqual([])
  })

  it('deletes both as before without a mount', async () => {
    const { home, run } = await prepare()
    await run()
    expect(existsSync(home)).toBe(false)
    expect(taken).toContain('record')
  })
})
