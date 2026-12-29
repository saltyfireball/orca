// BAD-1303, through the real wiring: a paired server's workspace that no worker made, created with a
// cross-store parent that is a bot's home on the home machine. The home announces its bot homes
// through the real RPC method, the server's `worktree ps` names the bot, the home's
// `worker-cleanup --bot` reaches the server's real pass (real git in a temporary repo), and the
// guarded `worktree rm` from that bot's chat reads the server's answer. Only the stores and the
// transport between the two machines are stood in.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ForkWorkerCleanupResult } from '../../../shared/fork/worker-archive'
import { FORK_WORKER_CLEANUP_BOT_HOMES_METHOD } from '../../../shared/fork/worker-archive'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { loadOrCreateHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'
import { FORK_WORKER_CLEANUP_METHODS } from '../../runtime/rpc/methods/fork/fork-worker-cleanup'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import { buildRuntimeWorktreePsSummaries } from '../../runtime/workspaces/process-listing/runtime-worktree-ps-summaries'
import {
  addTestWorktree,
  makeTestRepo,
  mergeIntoMain,
  type TestRepo
} from '../command-guards/command-guards-own-removal.test-fixture'
import { judgeOwnWorktreeRemoval } from '../command-guards/command-guards-own-removal'
import { forkOwnRemovalWorkerFactsOf } from '../command-guards/command-guards-own-worker-live'
import {
  announceForkBotHomes,
  readForkBotHomesRefusals,
  resetForkBotHomesAnnounceState
} from './worker-archive-bot-homes-announce'
import { formatWorkerCleanup } from '../../../cli/fork/worker-cleanup-handlers'
import { forkRecordedBotsOfWorktrees } from './worker-started-by-bot'
import { forkForgetRemovedDeviceBotHomes } from './worker-archive-parent-bot'
import {
  installForkTablesForTest,
  type ForkTablesTestHost
} from '../fork-tables/fork-tables.test-fixture'
import { withFlatParts } from '../flat-runtime.test-fixture'
import { forkTableWritesSettled } from '../fork-tables/fork-tables-client'

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => paths.userData })
}))
const SERVER = { id: 'env-server-a', name: 'server-a' }
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [SERVER]
}))

const HOME_FOLDER = 'folder-home-wren'
const BOTS = [
  { id: 'bot-wren', name: 'Wren', folderWorkspaceId: HOME_FOLDER },
  { id: 'bot-moss', name: 'Moss', folderWorkspaceId: 'folder-home-moss' }
]
const HOUR = 60 * 60_000

let repo: TestRepo
let work: ReturnType<typeof addTestWorktree>
let installationId: string
let serverDb: OrchestrationDb
let homeDb: OrchestrationDb
let agentsInWork: { paneKey: string; state: string }[]
let serverFile = ''
let opened = 0
let tables: ForkTablesTestHost

const method = (name: string) => {
  const found = FORK_WORKER_CLEANUP_METHODS.find((entry) => entry.name === name)
  if (!found) {
    throw new Error(`no method ${name}`)
  }
  return found
}

/** The server's own store: no bots, and the workspace's parent saved in another store. */
function serverStore() {
  return {
    getWorktreeMeta: () => undefined,
    getGitHubCache: () => ({ pr: {}, issue: {} }),
    getBots: () => [],
    getRepos: () => [{ id: 'repo1', path: repo.main, displayName: 'repo', kind: 'git' }],
    getSettings: () => ({}),
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getAllWorktreeMeta: () => ({}),
    getAllWorkspaceLineage: () => ({}),
    getAllCrossStoreWorkspaceLineage: () => ({
      [worktreeWorkspaceKey(work.id)]: {
        childWorkspaceKey: worktreeWorkspaceKey(work.id),
        childInstanceId: 'instance-work',
        parent: {
          installationId,
          workspaceKey: folderWorkspaceKey(HOME_FOLDER),
          instanceId: 'instance-home'
        },
        origin: 'cli' as const,
        capture: { source: 'explicit-cli-flag' as const, confidence: 'explicit' as const },
        createdAt: Date.now() - 3 * HOUR
      }
    })
  }
}

function serverRecord() {
  return {
    id: work.id,
    repoId: 'repo1',
    displayName: 'feature-one',
    path: work.path,
    branch: `refs/heads/${work.branch}`,
    isMainWorktree: false,
    isPinned: false,
    createdAt: Date.now() - 3 * HOUR,
    lastActivityAt: Date.now() - 3 * HOUR
  }
}

const serverRuntime = withFlatParts({
  getRuntimeId: () => 'runtime-server',
  requireStore: () => serverStore(),
  getOrchestrationDb: () => serverDb,
  listManagedWorktrees: async () => ({ worktrees: [serverRecord()] }),
  removeManagedWorktree: async () => undefined,
  getWorktreePs: async () => ({
    worktrees: [{ worktreeId: work.id, agents: agentsInWork, bot: serverPsBot() }]
  })
})

/** What the server's `worktree ps` says owns the workspace, through the real summary builder. */
function serverPsBot(): string | undefined {
  const row = {
    ...serverRecord(),
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    sortOrder: 0,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git: { path: work.path, head: 'abc', branch: work.branch, isBare: false, isMainWorktree: false }
  }
  const summaries = buildRuntimeWorktreePsSummaries({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test store with the reads the builder makes.
    store: serverStore() as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the builder reads.
    resolvedWorktrees: [row as never],
    platformByRepoId: new Map(),
    recordedBots: forkRecordedBotsOfWorktrees(serverDb, serverStore())
  })
  return [...summaries.values()].find((summary) => summary.worktreeId === work.id)?.bot
}

/** The paired transport: the home's calls land on the server's real handlers. */
async function callServer(environmentId: string, name: string, params: unknown): Promise<unknown> {
  expect(environmentId).toBe(SERVER.id)
  if (name === 'worktree.show') {
    return {
      worktree: { id: work.id, path: work.path, branch: work.branch, isMainWorktree: false }
    }
  }
  if (name === 'worktree.ps') {
    return serverRuntime.getWorktreePs()
  }
  return dispatchOnServer(name, params, pairedAs(callingDevice))
}

const HOME_DEVICE = 'device-home'
/** The device id the home's connection to the server carries; a computer that paired again has a new one. */
let callingDevice = HOME_DEVICE

/** What the server's websocket transport stamps on a call from a paired computer. */
function pairedAs(deviceId: string): RpcDispatchStreamingOptions {
  return {
    pairedDeviceId: deviceId,
    clientKind: 'runtime',
    callerScope: { kind: 'runtime-paired', grants: [] },
    authenticatedCallerFingerprint: `fingerprint-${deviceId}`
  }
}

/** The server's real dispatcher: admission, params and the caller the transport proved. */
async function dispatchOnServer(
  name: string,
  params: unknown,
  options: RpcDispatchStreamingOptions | undefined
): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only the runtime methods stood in above.
  const dispatcher = new RpcDispatcher({
    runtime: serverRuntime as never,
    methods: FORK_WORKER_CLEANUP_METHODS
  })
  const response = await dispatcher.dispatch(
    { id: `req-${name}`, authToken: 'token', method: name, params },
    options
  )
  if (!response.ok) {
    throw new Error(`${response.error.code}: ${response.error.message}`)
  }
  return response.result
}

/** The bot homes the server's file keeps, by installation and workspace key, once queued writes land. */
async function serverHomeRows(): Promise<unknown[]> {
  await forkTableWritesSettled()
  try {
    return serverDb.db
      .prepare(
        'SELECT installation_id, workspace_key, bot_name FROM fork_paired_bot_homes ORDER BY workspace_key'
      )
      .all()
  } catch {
    return []
  }
}

const homeRuntime = withFlatParts({
  requireStore: () => ({ getBots: () => BOTS }),
  bots: { list: () => BOTS },
  getOrchestrationDb: () => homeDb,
  isWorkerAgentInTurn: () => false,
  callOrchestrationWorkerServer: vi.fn(callServer)
})

async function homeCleanup(bot: string): Promise<ForkWorkerCleanupResult> {
  const run = method('fork.workerCleanup.run')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the home handler reads only the runtime methods stood in above.
  return (await run.handler(
    run.params.parse({ bot, dryRun: true, includeRemote: true, environment: SERVER.name }) as never,
    { runtime: homeRuntime } as never
  )) as ForkWorkerCleanupResult
}

async function guardedRemoval(paneBot: string) {
  return judgeOwnWorktreeRemoval(
    {
      bots: () => BOTS,
      botIdOfPane: () => paneBot,
      botIdOfSession: () => null,
      botIdOfWorktree: () => null,
      resolveWorktree: async () => {
        throw new Error('the target is on the server')
      },
      psRows: async () => [],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the facts read only the runtime methods stood in above.
      workerFacts: forkOwnRemovalWorkerFactsOf(homeRuntime as never, async () => [SERVER])
    },
    { workspaceId: 'home-ws', root: '/elsewhere', paneKey: 'tab:1' },
    { selector: `id:${work.id}`, deleteBranch: false, environment: SERVER.name },
    [],
    20_000
  )
}

beforeAll(() => {
  // One profile for the file: the app caches its user data path on first read.
  paths.userData = mkdtempSync(join(tmpdir(), 'parent-bot-home-'))
})

afterAll(() => {
  rmSync(paths.userData, { recursive: true, force: true })
})

beforeEach(async () => {
  installationId = await loadOrCreateHostInstallationId(paths.userData)
  repo = makeTestRepo()
  work = addTestWorktree(repo, 'feature-one')
  mergeIntoMain(repo, work.branch)
  serverFile = join(paths.userData, `server-${++opened}.db`)
  serverDb = new OrchestrationDb(serverFile)
  homeDb = new OrchestrationDb(':memory:')
  tables = await installForkTablesForTest(serverFile)
  agentsInWork = []
  callingDevice = HOME_DEVICE
  resetForkBotHomesAnnounceState()
})

afterEach(() => {
  tables.close()
  serverDb.close()
  homeDb.close()
  rmSync(dirname(repo.main), { recursive: true, force: true })
})

describe('a server workspace whose cross-store parent is a bot home', () => {
  it('is that bot once the home announces its homes: ps names it and cleanup takes it', async () => {
    expect(serverPsBot()).toBeUndefined()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the announce reads only the runtime methods stood in above.
    announceForkBotHomes(homeRuntime as never)
    await vi.waitFor(() =>
      expect(homeRuntime.parts.orchestration.callOrchestrationWorkerServer).toHaveBeenCalledWith(
        SERVER.id,
        FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
        expect.anything(),
        expect.any(Number)
      )
    )
    await vi.waitFor(() => expect(serverPsBot()).toBe('Wren'))

    const result = await homeCleanup('Wren')
    expect(result.servers[0]).toMatchObject({ ok: true })
    expect(result.servers[0].rows).toEqual([
      expect.objectContaining({
        worktreeId: work.id,
        botName: 'Wren',
        outcome: 'remove',
        parentHome: true
      })
    ])
    expect((await homeCleanup('Moss')).servers[0].rows).toEqual([])
  })

  it('lets that bot remove it through the guard, and no other bot', async () => {
    expect((await guardedRemoval('bot-wren')).decision).toMatchObject({
      allowed: true,
      bot: 'Wren'
    })
    expect((await guardedRemoval('bot-moss')).decision).toMatchObject({
      allowed: false,
      failed: 'target-not-owned'
    })
  })

  it('keeps it while an agent is open in it, for cleanup and the guard', async () => {
    agentsInWork = [{ paneKey: 'tab:9', state: 'done' }]
    const row = (await homeCleanup('Wren')).servers[0].rows[0]
    expect(row).toMatchObject({ outcome: 'skip', reason: 'agent-open', canForce: false })
    expect((await guardedRemoval('bot-wren')).decision).toMatchObject({
      allowed: false,
      failed: 'agent-running'
    })
  })

  it('keeps it when its tree is dirty', async () => {
    writeFileSync(join(work.path, 'notes.txt'), 'not committed\n')
    const row = (await homeCleanup('Wren')).servers[0].rows[0]
    expect(row).toMatchObject({ outcome: 'skip', reason: 'uncommitted-changes' })
    expect((await guardedRemoval('bot-wren')).decision).toMatchObject({
      allowed: false,
      failed: 'worker-not-finished'
    })
  })
})

describe('who may announce bot homes (BAD-1303 follow-up)', () => {
  const forged = (id: string) => ({
    installationId: id,
    homes: [{ workspaceKey: folderWorkspaceKey('folder-elsewhere'), name: 'Moss' }]
  })

  it('refuses another paired computer naming the home installation, and keeps its rows', async () => {
    await homeCleanup('Wren')
    const before = await serverHomeRows()
    expect(before).toEqual([
      expect.objectContaining({
        installation_id: installationId,
        bot_name: 'Moss'
      }),
      expect.objectContaining({
        installation_id: installationId,
        bot_name: 'Wren'
      })
    ])

    await expect(
      dispatchOnServer(
        FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
        forged(installationId),
        pairedAs('device-other')
      )
    ).rejects.toThrow(/Another paired computer/)
    // BAD-1375: the cleanup call itself goes on and names the refusal; the rows stay.
    await expect(
      dispatchOnServer(
        'fork.workerCleanup.run',
        { dryRun: true, botHomes: { installationId, homes: [] } },
        pairedAs('device-other')
      )
    ).resolves.toMatchObject({ botHomesRefused: expect.stringMatching(/Another paired computer/) })
    expect(await serverHomeRows()).toEqual(before)
    expect(serverPsBot()).toBe('Wren')
  })

  it('refuses a local caller and a phone, which hold no pairing to announce from', async () => {
    await expect(
      dispatchOnServer(FORK_WORKER_CLEANUP_BOT_HOMES_METHOD, forged(installationId), undefined)
    ).rejects.toThrow(/only from a paired computer/)
    await expect(
      dispatchOnServer(
        'fork.workerCleanup.run',
        { dryRun: true, botHomes: forged(installationId) },
        undefined
      )
    ).rejects.toThrow(/only from a paired computer/)
    await expect(
      dispatchOnServer(FORK_WORKER_CLEANUP_BOT_HOMES_METHOD, forged(installationId), {
        ...pairedAs('device-phone'),
        clientKind: 'mobile',
        callerScope: { kind: 'mobile' }
      })
    ).rejects.toThrow()
    expect(await serverHomeRows()).toEqual([])
    expect(serverPsBot()).toBeUndefined()
  })

  it('lets the pairing that announced an installation replace its homes, and a new one once it is removed', async () => {
    await homeCleanup('Wren')
    await dispatchOnServer(
      FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
      { installationId, homes: [] },
      pairedAs(HOME_DEVICE)
    )
    expect(await serverHomeRows()).toEqual([])

    forkForgetRemovedDeviceBotHomes(HOME_DEVICE)
    await dispatchOnServer(
      FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
      forged(installationId),
      pairedAs('device-repaired')
    )
    expect(await serverHomeRows()).toEqual([
      expect.objectContaining({
        installation_id: installationId,
        bot_name: 'Moss'
      })
    ])
    forkForgetRemovedDeviceBotHomes('device-repaired')
    expect(await serverHomeRows()).toEqual([])
  })
})

describe('a computer that paired again while its old device is still listed (BAD-1375)', () => {
  const REPAIRED = 'device-repaired'

  it('still cleans what the stored homes prove and names the refused announce', async () => {
    await homeCleanup('Wren')
    const before = await serverHomeRows()
    callingDevice = REPAIRED

    const result = await homeCleanup('Wren')

    expect(result.servers[0]).toMatchObject({ ok: true })
    expect(result.servers[0].rows[0]).toMatchObject({ outcome: 'remove', botName: 'Wren' })
    expect(result.servers[0].botHomesRefused).toMatch(/Another paired computer/)
    expect(result.servers[0].botHomesRefused).toContain(`reset-bot-homes ${installationId}`)
    expect(formatWorkerCleanup(result)).toMatch(/server-a: bot homes not taken: Another paired/)
    expect(await serverHomeRows()).toEqual(before)
  })

  it('shows the refusal on the announcing computer, and on the server beside the claim', async () => {
    await homeCleanup('Wren')
    callingDevice = REPAIRED
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the announce reads only the runtime methods stood in above.
    announceForkBotHomes(homeRuntime as never, Date.now() + 10 * 60_000)
    await vi.waitFor(() => expect(readForkBotHomesRefusals()).toHaveLength(1))
    expect(readForkBotHomesRefusals()[0]).toMatchObject({ server: 'server-a' })
    expect(readForkBotHomesRefusals()[0].message).toMatch(/Another paired computer/)

    const status = (await dispatchOnServer(
      'fork.workerCleanup.status',
      {},
      pairedAs(HOME_DEVICE)
    )) as { botHomesRefused: { installationId: string }[] }
    expect(status.botHomesRefused).toEqual([expect.objectContaining({ installationId })])
    expect(JSON.stringify(status)).not.toContain(REPAIRED)
  })

  it('lets the owner reset the claim, and the next announce is taken', async () => {
    await homeCleanup('Wren')
    callingDevice = REPAIRED
    await homeCleanup('Wren')
    const claims = (await dispatchOnServer('fork.workerCleanup.botHomesClaims', {}, undefined)) as {
      claims: { installationId: string; refusedDeviceId?: string }[]
    }
    expect(claims.claims).toEqual([
      expect.objectContaining({ installationId, refusedDeviceId: REPAIRED })
    ])

    await expect(
      dispatchOnServer('fork.workerCleanup.resetBotHomes', { installationId }, undefined)
    ).resolves.toEqual({ reset: true })

    const result = await homeCleanup('Wren')
    expect(result.servers[0].botHomesRefused).toBeUndefined()
    const after = (await dispatchOnServer('fork.workerCleanup.botHomesClaims', {}, undefined)) as {
      claims: { ownerDeviceId: string; refusedDeviceId?: string }[]
    }
    expect(after.claims).toHaveLength(1)
    expect(after.claims[0].ownerDeviceId).toBe(REPAIRED)
    expect(after.claims[0].refusedDeviceId).toBeUndefined()
  })

  it('refuses a paired computer asking for the reset, so it cannot take an installation over', async () => {
    await homeCleanup('Wren')
    await expect(
      dispatchOnServer(
        'fork.workerCleanup.resetBotHomes',
        { installationId },
        pairedAs('device-other')
      )
    ).rejects.toThrow()
    await expect(
      dispatchOnServer(
        FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
        { installationId, homes: [] },
        pairedAs('device-other')
      )
    ).rejects.toThrow(/Another paired computer/)
    expect(await serverHomeRows()).toHaveLength(2)
  })
})

describe('a claim written off the main thread (BAD-1645)', () => {
  const homes = (name: string) => ({
    installationId,
    homes: [{ workspaceKey: folderWorkspaceKey(HOME_FOLDER), name }]
  })

  it('refuses a second device while the first claim is still being written, and answers the first only once it is on disk', async () => {
    tables.hangOn.add('pairedBotHomes.record')
    let answered = false
    const first = dispatchOnServer(
      FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
      homes('Wren'),
      pairedAs(HOME_DEVICE)
    ).then(() => {
      answered = true
    })
    await expect(
      dispatchOnServer(
        FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
        homes('Moss'),
        pairedAs('device-other')
      )
    ).rejects.toThrow(/Another paired computer/)
    expect(answered).toBe(false)

    // The process dies before the claim lands: the first announce was never answered, the file
    // holds no claim, and the next start reads none.
    void first.catch(() => undefined)
    await tables.crash()
    expect(answered).toBe(false)
    expect(await serverHomeRows()).toEqual([])
    await dispatchOnServer(
      FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
      homes('Wren'),
      pairedAs(HOME_DEVICE)
    )
    await tables.restart()
    await expect(
      dispatchOnServer(
        FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
        homes('Moss'),
        pairedAs('device-other')
      )
    ).rejects.toThrow(/Another paired computer/)
    expect(serverPsBot()).toBe('Wren')
  })

  it('undoes a claim whose write failed, so nothing acts on a claim the file lacks', async () => {
    tables.crashOn.add('pairedBotHomes.record')
    await expect(
      dispatchOnServer(FORK_WORKER_CLEANUP_BOT_HOMES_METHOD, homes('Wren'), pairedAs(HOME_DEVICE))
    ).rejects.toThrow(/could not be saved/)
    expect(serverPsBot()).toBeUndefined()
    tables.crashOn.clear()
    await dispatchOnServer(
      FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
      homes('Moss'),
      pairedAs('device-other')
    )
    expect(serverPsBot()).toBe('Moss')
  })

  it('keeps a removed device out after a restart: its claim and homes are gone from the file', async () => {
    await dispatchOnServer(
      FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
      homes('Wren'),
      pairedAs(HOME_DEVICE)
    )
    forkForgetRemovedDeviceBotHomes(HOME_DEVICE)
    await tables.restart()
    expect(serverPsBot()).toBeUndefined()
    await dispatchOnServer(
      FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
      homes('Moss'),
      pairedAs('device-other')
    )
    await tables.restart()
    await expect(
      dispatchOnServer(FORK_WORKER_CLEANUP_BOT_HOMES_METHOD, homes('Wren'), pairedAs(HOME_DEVICE))
    ).rejects.toThrow(/Another paired computer/)
  })

  it('undoes a claim whose write failed even when another device was refused meanwhile', async () => {
    tables.crashOn.add('pairedBotHomes.record')
    const first = dispatchOnServer(
      FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
      homes('Wren'),
      pairedAs(HOME_DEVICE)
    )
    const second = dispatchOnServer(
      FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
      homes('Moss'),
      pairedAs('device-other')
    )
    await Promise.all([
      expect(first).rejects.toThrow(/could not be saved/),
      expect(second).rejects.toThrow(/Another paired computer/)
    ])
    tables.crashOn.clear()
    await dispatchOnServer(
      FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
      homes('Moss'),
      pairedAs('device-third')
    )
    expect(serverPsBot()).toBe('Moss')
  })

  it('refuses announces and resets while the claims on disk cannot be read, then takes them', async () => {
    await dispatchOnServer(
      FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
      homes('Wren'),
      pairedAs(HOME_DEVICE)
    )
    await tables.crash(['pairedBotHomes.load'])
    await expect(
      dispatchOnServer(
        FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
        homes('Moss'),
        pairedAs('device-other')
      )
    ).rejects.toThrow(/cannot be read/)
    await expect(
      dispatchOnServer('fork.workerCleanup.resetBotHomes', { installationId }, undefined)
    ).rejects.toThrow(/cannot be read/)
    tables.crashOn.clear()
    await expect(
      dispatchOnServer(
        FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
        homes('Moss'),
        pairedAs('device-other')
      )
    ).rejects.toThrow(/Another paired computer/)
  })
})
