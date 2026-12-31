// Bot Tidy-up from the CLI (BAD-1318): `orca bot set --tidy-up` and `orca bot show` through the real
// handlers, RPC dispatcher, bots.update, BotController and store on a temp home, and the real Tidy-up
// runner reading the bots the controller holds. Faked: bots.list (its stock handler reads the whole
// runtime), served from the same controller, and the host around the runner (power, the chat a run
// would start, which records the bot and refuses).
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

const osHome = vi.hoisted(() => ({ dir: '' }))
const data = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => osHome.dir
}))
vi.mock('electron', () => ({ app: { getPath: () => data.dir } }))
vi.mock('../../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(() => []),
  sshConfigHostsToTargets: vi.fn(() => [])
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import { RuntimeProjectGroupController } from '../../runtime/repositories/runtime-project-group-controller'
import { BotController } from '../../bots/core/bot-controller'
import { botsRootFolder, localBotHomeFilesystem } from '../../bots/workspaces/bot-home'
import { BotLookAroundStore } from '../../bots/look-around/bot-look-around-store'
import { BotTidyUpRunner } from '../../bots/soul-memory/bot-memory-tidy-up-runner'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { BOT_METHODS } from '../../runtime/rpc/methods/bots'
import { FORK_BOT_SET_HANDLERS } from '../../../cli/fork/bot-set-handlers'
import { FORK_BOT_SHOW_HANDLERS } from '../../../cli/fork/bot-set-tidy-up'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { RuntimeClientError } from '../../../cli/runtime/connection/types'
import type { Bot } from '../../../shared/bot-types'
import { resetForkPauseAllCacheForTests } from '../pause-all/pause-all-state'
import { withFlatParts } from '../flat-runtime.test-fixture'

const DAY_MS = 24 * 60 * 60 * 1000

/** 3:30 AM local, `days` after today: inside a night's tidy-up hours. */
function nightAfter(days: number): number {
  const at = new Date(Date.now() + days * DAY_MS)
  // Past 4 AM: upstream (v1.4.287) starts each bot at its own time in the night's first hour.
  at.setHours(4, 10, 0, 0)
  return at.getTime()
}

const power = {
  settled: () => true,
  checkFullWake: async () => true,
  suspends: () => 0,
  epoch: () => 0,
  awakeNow: () => Date.now(),
  wallNow: () => Date.now(),
  holdAwake: () => () => {}
}

describe('orca bot set --tidy-up and orca bot show', () => {
  let store: Store
  let bots: BotController
  let dispatcher: RpcDispatcher
  let printed: string[]

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-tidy-up-data-'))
    data.dir = testState.dir
    osHome.dir = mkdtempSync(join(tmpdir(), 'orca-bot-tidy-up-home-'))
    resetForkPauseAllCacheForTests()
    store = createStore()
    const projectGroups = new RuntimeProjectGroupController({
      getStore: () => store,
      resolveRepo: vi.fn(),
      notifyReposChanged: vi.fn(),
      resolveFolderConnectionId: () => null,
      teardownFolderWorkspacePtys: vi.fn(async () => undefined),
      acquireFileWatcherRemoval: vi.fn(async () => ({ finish: async () => undefined })),
      cleanupRemovedFolderWorkspaceState: vi.fn(),
      emitWorktreeLifecycle: vi.fn(),
      assertNoLiveChildWorker: () => {}
    })
    bots = new BotController({
      getStore: () => store,
      notifyBotsWritten: vi.fn(),
      shareRolesFile: () => join(testState.dir, 'bot-share-roles.json'),
      createFolderWorkspace: async (input) =>
        (await projectGroups.createFolderWorkspace(input)).folderWorkspace,
      deleteFolderWorkspace: vi.fn(async () => ({ deleted: true })) as never,
      deleteBotAutomations: vi.fn(async () => ({ removed: 0 })) as never,
      leaveBotGroups: vi.fn(async () => {}),
      botsRoot: () => botsRootFolder(),
      slackIconsRoot: () => join(botsRootFolder(), '..', 'bot-slack-icons'),
      filesystem: localBotHomeFilesystem,
      forgetBot: vi.fn()
    })
    const runtime = withFlatParts({
      bots,
      listRepos: () => [],
      getRuntimeId: () => 'test',
      notifyMessageArrived: vi.fn()
    })
    const update = BOT_METHODS.find((method) => method.name === 'bots.update')!
    dispatcher = new RpcDispatcher({ runtime: runtime as never, methods: [update] })
    printed = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      printed.push(line)
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(osHome.dir, { recursive: true, force: true })
  })

  function context(flags: Record<string, string | true>): HandlerContext {
    return {
      flags: new Map(Object.entries(flags)),
      cwd: osHome.dir,
      json: true,
      client: {
        call: async (method: string, params?: unknown) => {
          if (method === 'bots.list') {
            return { id: '1', ok: true, result: { bots: bots.list() }, _meta: { runtimeId: 't' } }
          }
          const response = await dispatcher.dispatch({ id: '1', authToken: 'tok', method, params })
          if (!response.ok) {
            throw new RuntimeClientError(response.error.code, response.error.message)
          }
          return response
        }
      }
    } as unknown as HandlerContext
  }
  const set = (flags: Record<string, string | true>) =>
    FORK_BOT_SET_HANDLERS['bot set']!(context(flags))
  const show = (bot: string) => FORK_BOT_SHOW_HANDLERS['bot show']!(context({ bot }))
  const lastJson = () => JSON.parse(printed.at(-1)!).result
  const byId = (id: string) => bots.list().find((bot) => bot.id === id)!

  /** The real runner over the controller's bots: the ids it started a run for at `at`, once
   *  `count` have started (the tick admits every due bot at once). */
  async function nightRuns(at: number, count: number): Promise<string[]> {
    const started: string[] = []
    const startConversation = vi.fn(async (bot: Bot) => {
      started.push(bot.id)
      throw new Error('no host in this test')
    })
    const runner = new BotTidyUpRunner({
      bots: () => bots.list(),
      store: new BotLookAroundStore({ read: () => null, write: async () => {} }, () => {}),
      newChats: async () => [
        { title: 'Plans', lines: [{ by: 'owner', text: 'Water the plants on Fridays.' }] }
      ],
      usageLimitOf: async () => null,
      busy: () => false,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run that never starts reads no memory.
      memory: { change: vi.fn(), history: async () => [] } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run that never starts reads no files.
      fs: { readText: async () => '', statFile: async () => null } as never,
      memoryFiles: async () => [],
      ownSkills: async () => '',
      homeFolder: () => osHome.dir,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runner calls only startConversation and release here.
      sessions: { startConversation, sendToChat: vi.fn(), release: async () => {} } as never,
      watchTurns: async () => ({ next: () => new Promise<never>(() => {}), dispose: () => {} }),
      stopTurn: async () => ({ outcome: 'accepted' }),
      turnRunning: () => false,
      noteTidied: () => {},
      turnOff: vi.fn(async () => {}),
      power,
      now: () => at
    })
    await runner.tick()
    await vi.waitFor(() => expect(started.length).toBeGreaterThanOrEqual(count))
    return started.sort()
  }

  it('turns one bot off so its night has no run, then on again, leaving the others alone', async () => {
    const lantern = await bots.create({ name: 'Lantern' })
    const beacon = await bots.create({ name: 'Beacon' })
    const harbor = await bots.create({ name: 'Harbor' })
    await set({ bot: 'Harbor', 'tidy-up': 'week' })
    const harborBefore = byId(harbor.id).tidyUp
    expect(harborBefore).toMatchObject({ on: true, every: 'week' })

    await set({ bot: 'lantern', 'tidy-up': 'off' })
    // The same record the settings switch saves: off, its pace kept for when it is turned back on.
    expect(byId(lantern.id).tidyUp).toEqual({ on: false, every: 'night', at: '03:00' })
    expect(lastJson().bots[0]).toMatchObject({ id: lantern.id, tidyUp: { on: false } })
    expect(byId(beacon.id).tidyUp).toBeUndefined()
    expect(byId(harbor.id).tidyUp).toEqual(harborBefore)

    await show('Lantern')
    expect(lastJson().bot).toMatchObject({ id: lantern.id, tidyUp: { on: false, every: 'night' } })
    await show('Beacon')
    expect(lastJson().bot.tidyUp).toEqual({ on: true, every: 'night', at: '03:00' })

    expect(await nightRuns(nightAfter(1), 2)).toEqual([beacon.id, harbor.id].sort())

    const before = Date.now()
    await set({ bot: lantern.id, 'tidy-up': 'on' })
    const back = byId(lantern.id).tidyUp!
    expect(back).toMatchObject({ on: true, every: 'night' })
    expect(back.since).toBeGreaterThanOrEqual(before)
    expect(byId(beacon.id).tidyUp).toBeUndefined()
    expect(byId(harbor.id).tidyUp).toEqual(harborBefore)

    expect(await nightRuns(nightAfter(2), 3)).toEqual([lantern.id, beacon.id, harbor.id].sort())
  })

  it('night and week set the pace, and a bad value or no --bot saves nothing', async () => {
    const lantern = await bots.create({ name: 'Lantern' })
    await set({ bot: 'Lantern', 'tidy-up': 'off' })
    await set({ bot: 'Lantern', 'tidy-up': 'week' })
    expect(byId(lantern.id).tidyUp).toMatchObject({ on: true, every: 'week' })
    await set({ bot: 'Lantern', 'tidy-up': 'on' })
    expect(byId(lantern.id).tidyUp).toMatchObject({ on: true, every: 'week' })
    await set({ bot: 'Lantern', 'tidy-up': 'night' })
    expect(byId(lantern.id).tidyUp).toMatchObject({ on: true, every: 'night' })

    await expect(set({ bot: 'Lantern', 'tidy-up': 'sometimes' })).rejects.toThrow(
      '--tidy-up takes on, off, night, week'
    )
    await expect(set({ all: true, 'tidy-up': 'off' })).rejects.toThrow('--bot <name>')
    expect(byId(lantern.id).tidyUp).toMatchObject({ on: true, every: 'night' })
  })
})
