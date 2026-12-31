// Bot profile from the CLI (BAD-1096): `orca bot set` rename, pause and purpose through the real
// handler, RPC dispatcher, bots.update and fork.bots.* methods, BotController and store, orchestration
// database and SOUL.md on a temp home. Faked: bots.list (its stock handler reads the whole runtime),
// served from the same controller.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { soulDescription } from '../../../shared/bot-soul'
import { withSoulPurpose } from '../../../shared/fork/bot-soul-purpose'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import { RuntimeProjectGroupController } from '../../runtime/repositories/runtime-project-group-controller'
import { BotController } from '../../bots/core/bot-controller'
import {
  botHomeFolder,
  botsRootFolder,
  localBotHomeFilesystem
} from '../../bots/workspaces/bot-home'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { BOT_METHODS } from '../../runtime/rpc/methods/bots'
import { FORK_BOT_PROFILE_METHODS } from '../../runtime/rpc/methods/fork/fork-bot-profile'
import { FORK_BOT_SET_HANDLERS } from '../../../cli/fork/bot-set-handlers'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { RuntimeClientError } from '../../../cli/runtime/connection/types'
import type { BotRequestRecord } from '../../bots/requests/bot-request-view'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { withFlatParts } from '../flat-runtime.test-fixture'
import type { Bot } from '../../../shared/bot-types'

const osHome = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => osHome.dir
}))
vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))
vi.mock('../../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(() => []),
  sshConfigHostsToTargets: vi.fn(() => [])
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

describe('withSoulPurpose', () => {
  it('replaces only the description paragraph, which soulDescription then reads', () => {
    const soul = '# Milo\n\nKeeps a list\nof chores.\n\n## How I work\n\n- Reads the list.\n'
    const next = withSoulPurpose(soul, 'Waters the plants.')
    expect(next).toBe('# Milo\n\nWaters the plants.\n\n## How I work\n\n- Reads the list.\n')
    expect(soulDescription(next)).toBe('Waters the plants.')
  })

  it('replaces the starter line, and adds one after the title when the first text is a section', () => {
    const starter =
      '# Milo\n\nDescribe Milo here: what it is for, how it talks, and what it must never do.\n'
    expect(withSoulPurpose(starter, 'Waters the plants.')).toBe('# Milo\n\nWaters the plants.\n')
    const sectioned = '# Milo\n\n## Never\n\n- Force-push.\n'
    const next = withSoulPurpose(sectioned, 'Waters the plants.')
    expect(next).toBe('# Milo\n\nWaters the plants.\n\n## Never\n\n- Force-push.\n')
    expect(soulDescription(next)).toBe('Waters the plants.')
    expect(withSoulPurpose('# Milo\n', 'Waters the plants.')).toBe('# Milo\n\nWaters the plants.\n')
  })
})

describe('orca bot set --name | --pause | --resume | --purpose', () => {
  let store: Store
  let bots: BotController
  let db: OrchestrationDb
  let dispatcher: RpcDispatcher
  let printed: string[]

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-profile-data-'))
    osHome.dir = mkdtempSync(join(tmpdir(), 'orca-bot-profile-home-'))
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
    db = new OrchestrationDb(join(testState.dir, 'orchestration.db'))
    const runtime = withFlatParts({
      bots,
      getOrchestrationDb: () => db,
      listRepos: () => [],
      getRuntimeId: () => 'test',
      notifyMessageArrived: vi.fn()
    })
    const update = BOT_METHODS.find((method) => method.name === 'bots.update')!
    dispatcher = new RpcDispatcher({
      runtime: runtime as never,
      methods: [update, ...FORK_BOT_PROFILE_METHODS]
    })
    printed = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      printed.push(line)
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    db.close()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(osHome.dir, { recursive: true, force: true })
  })

  const calls: string[] = []
  function run(flags: Record<string, string | true>): Promise<void> {
    const ctx = {
      flags: new Map(Object.entries(flags)),
      cwd: osHome.dir,
      json: true,
      client: {
        call: async (method: string, params?: unknown) => {
          calls.push(method)
          if (method === 'bots.list') {
            return { id: '1', ok: true, result: { bots: bots.list() }, _meta: { runtimeId: 't' } }
          }
          const response = await dispatcher.dispatch({
            id: '1',
            authToken: 'tok',
            method,
            params
          })
          if (!response.ok) {
            throw new RuntimeClientError(response.error.code, response.error.message)
          }
          return response
        }
      }
    } as unknown as HandlerContext
    return FORK_BOT_SET_HANDLERS['bot set']!(ctx)
  }
  const lastJson = () => JSON.parse(printed.at(-1)!).result.bots[0]
  const soulOf = (bot: Bot) => readFileSync(join(botHomeFolder(bot), 'SOUL.md'), 'utf8')
  const byId = (id: string) => bots.list().find((bot) => bot.id === id)!

  function unreadRequestTo(bot: Bot): void {
    const runId = db.runs.createRun({
      objective: 'asker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: testOrcaSessionId('00000000-0000-4000-8000-00000000b0b0')
    }).id
    const record: BotRequestRecord = {
      fromBotId: 'asker',
      fromBotName: 'Asker',
      toBotId: bot.id,
      toBotName: bot.name,
      purpose: 'handoff',
      depth: 1,
      askers: [],
      request: null,
      conversation: null
    }
    const admitted = db.botRequests.admitBotRequest({
      rootKey: 'tide',
      fromBotId: 'asker',
      toBotId: bot.id,
      purpose: 'handoff',
      depth: 1,
      record: JSON.stringify(record),
      message: {
        from: `run:${runId}`,
        to: 'orca_session_id:chat',
        subject: 'Check the tide table',
        type: 'handoff',
        runId
      }
    })
    expect(admitted.kind).toBe('sent')
  }

  it('renames by id and writes the purpose into SOUL.md only, refusing a taken name', async () => {
    const lantern = await bots.create({ name: 'Lantern' })
    await bots.create({ name: 'Beacon' })
    const soulPath = join(botHomeFolder(lantern), 'SOUL.md')
    writeFileSync(soulPath, '# Lantern\n\nOld purpose.\n\n## Never\n\n- Delete files.\n')

    await expect(run({ bot: 'Lantern', name: 'beacon' })).rejects.toThrow('already named Beacon')
    expect(byId(lantern.id).name).toBe('Lantern')

    await run({ bot: 'Lantern', name: 'Harbor', purpose: 'Answers\nrelease questions.' })
    expect(byId(lantern.id).name).toBe('Harbor')
    expect(soulOf(byId(lantern.id))).toBe(
      '# Lantern\n\nAnswers release questions.\n\n## Never\n\n- Delete files.\n'
    )
    expect(lastJson()).toMatchObject({
      id: lantern.id,
      name: 'Harbor',
      purpose: 'Answers release questions.',
      purposeChanged: true
    })

    writeFileSync(join(osHome.dir, 'purpose.txt'), 'Answers release questions.\n')
    await run({ bot: 'Harbor', 'purpose-file': 'purpose.txt' })
    expect(lastJson()).toMatchObject({ purposeChanged: false })
  })

  it('pauses only with --yes when it drops unread requests, then resumes', async () => {
    const lantern = await bots.create({ name: 'Lantern' })
    unreadRequestTo(lantern)
    calls.length = 0
    await expect(run({ bot: 'Lantern', pause: true })).rejects.toThrow('drops 1 unread request')
    expect(calls).not.toContain('bots.update')
    expect(byId(lantern.id).paused).toBe(false)

    await run({ bot: 'Lantern', pause: true, yes: true })
    expect(byId(lantern.id).paused).toBe(true)
    expect(lastJson()).toMatchObject({ paused: true, droppedRequests: 1 })
    expect(db.botRequestOutcomes.listUnreadBotRequests(lantern.id)).toHaveLength(0)

    await run({ bot: 'Lantern', resume: true })
    expect(byId(lantern.id).paused).toBe(false)
    expect(lastJson()).toMatchObject({ paused: false })
    expect(lastJson().droppedRequests).toBeUndefined()
  })
})
