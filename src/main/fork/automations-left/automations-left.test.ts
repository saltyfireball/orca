// BAD-2329 (FORK.md "Automations a deleted workspace leaves"): the real `orca worktree rm` handler over
// the real RPC dispatcher, runtime, store and git. It names the automation still pointing at the
// workspace, deletes, and pauses nothing; the person's choice then pauses that one alone, and a paused
// one can be pointed at another workspace.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { WORKTREE_HANDLERS } from '../../../cli/workspaces/worktree'
import type { RuntimeClient } from '../../../cli/runtime/client'
import type { AutomationListResult } from '#shared/automations/ownership/automation-list-scope'
import { automationsLeftBy, pauseAutomationsLeft } from '#shared/fork/automations-left'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { loadOrchestrationDbClass } from '../../runtime/orchestration/db/orchestration-db-class'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import {
  closeWorktreeRemovalRecords,
  setWorktreeRemovalRecordsDirectory
} from '../../workspaces/removal/worktree-removal-table'
import {
  createLostWorkRepo,
  createLostWorkSandbox,
  type LostWorkSandbox
} from '../lost-work/lost-work.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

const CHAT = '33333333-3333-4333-8333-333333333333'
let sandbox: LostWorkSandbox

beforeEach(async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-automations-left-'))
  installFakeAppEnvironment({ getPath: () => testState.dir })
  setWorktreeRemovalRecordsDirectory(testState.dir)
  sandbox = await createLostWorkSandbox()
  // The test itself may run inside an agent: no caller belongs to the workspace.
  for (const name of ['ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY', 'ORCA_AGENT_SESSION_ID']) {
    vi.stubEnv(name, '')
  }
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await closeWorktreeRemovalRecords()
  await closeTestStores()
  await sandbox.dispose()
  rmSync(testState.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

async function host() {
  const { path: repoPath } = await createLostWorkRepo(sandbox, 'lab')
  // The host awaits the lazily loaded database code before a runtime opens one.
  await loadOrchestrationDbClass()
  const store = await createStore()
  store.addRepo(makeRepo({ id: 'r1', path: repoPath, displayName: 'lab', kind: 'git' }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const runtime = new OrcaRuntimeService(store as never, undefined, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a removal only lists this host's terminals, and there are none.
    getLocalProvider: () => ({ listProcesses: async () => [] }) as never
  })
  const dispatcher = new RpcDispatcher({ runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  const call = async (method: string, params: object = {}): Promise<{ result: unknown }> => {
    const reply = await dispatcher.dispatch(
      { id: method, authToken: 'tok', method, params },
      { caller: { kind: 'desktop' } }
    )
    if (!reply.ok) {
      throw new Error(`${method}: ${reply.error.message}`)
    }
    return reply
  }
  const workspace = async (name: string) => {
    const path = join(sandbox.root, name)
    await sandbox.run(repoPath, 'worktree', 'add', '-q', '-b', name, path)
    const id = `r1::${path}`
    store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), {
      orcaCreatedAt: 1,
      createdAt: 1
    })
    return { id, path }
  }
  const automation = async (name: string, target: object) => {
    await call('automation.create', {
      name,
      prompt: 'Summarize the sample',
      agentId: 'claude',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 0,
      ...target
    })
    return store.listAutomations().find((entry) => entry.name === name)!
  }
  const rm = async (id: string, json: boolean) => {
    const said: string[] = []
    vi.spyOn(console, 'error').mockImplementation((line) => void said.push(String(line)))
    const printed: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line) => void printed.push(String(line)))
    const client = {
      isRemote: false,
      call: (method: string, params?: object) => call(method, params)
    }
    await WORKTREE_HANDLERS['worktree rm']!({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls `call` and reads isRemote.
      client: client as unknown as RuntimeClient,
      flags: new Map([['worktree', `id:${id}`]]),
      cwd: sandbox.root,
      json
    })
    return { said: said.join('\n'), printed: printed.join('\n') }
  }
  const enabled = () =>
    Object.fromEntries(store.listAutomations().map((entry) => [entry.name, entry.enabled]))
  return { store, call, workspace, automation, rm, enabled }
}

// Real git, the runtime and a removal can take seconds on a busy host.
it('names what still points at the workspace, deletes it, and pauses only what a person chose', async () => {
  const h = await host()
  const gone = await h.workspace('gone')
  const kept = await h.workspace('kept')
  const at = (id: string) => ({ workspace: `id:${id}`, workspaceMode: 'existing' })
  const nightly = await h.automation('Nightly\u001B[2J sample', at(gone.id))
  await h.automation('Weekly sample', at(gone.id))
  await h.automation('Elsewhere', at(kept.id))

  const { said } = await h.rm(gone.id, false)
  expect(existsSync(gone.path)).toBe(false)
  expect(said).toContain('"Nightly [2J sample", "Weekly sample"')
  expect(said).toContain(`orca automations edit ${nightly.id} --disabled`)
  expect(said).not.toContain('Elsewhere')
  expect(h.enabled()).toEqual({ [nightly.name]: true, 'Weekly sample': true, Elsewhere: true })

  const by = { workspaceIds: [gone.id] }
  const list = async () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: automation.list's reply on this host.
    (await h.call('automation.list')).result as AutomationListResult
  const failed = await pauseAutomationsLeft(
    { list, update: (params) => h.call('automation.update', params) },
    // Named before it was asked about, but not pointing there: never paused.
    [
      { id: nightly.id, name: nightly.name },
      ...automationsLeftBy(await list(), { workspaceIds: [kept.id] })
    ],
    by
  )
  expect(failed).toEqual([])
  expect(h.enabled()).toEqual({ [nightly.name]: false, 'Weekly sample': true, Elsewhere: true })

  await h.call('automation.update', { id: nightly.id, updates: { workspace: `id:${kept.id}` } })
  const moved = h.store.listAutomations().find(({ id }) => id === nightly.id)
  expect(moved).toMatchObject({ workspaceId: kept.id, enabled: false })
}, 60_000)

// Real git, the runtime and a removal can take seconds on a busy host.
it('says the names in the JSON reply too, and nothing for a workspace without automations', async () => {
  const h = await host()
  const plain = await h.workspace('plain')
  const used = await h.workspace('used')
  const nightly = await h.automation('Nightly', {
    workspace: `id:${used.id}`,
    workspaceMode: 'existing'
  })

  const quiet = await h.rm(plain.id, false)
  expect(quiet.said).toBe('')
  expect(quiet.printed).not.toContain('utomation')
  const { said, printed } = await h.rm(used.id, true)
  expect(said).toBe('')
  expect(JSON.parse(printed).result.automationsLeft).toEqual([{ id: nightly.id, name: 'Nightly' }])
}, 60_000)

it('finds the repeating automations a chat made or that run in it, and leaves out its waits', () => {
  const row = { enabled: true, workspaceMode: 'new_per_run', workspaceId: null } as const
  const made = { kind: 'agent', session: CHAT } as const
  const automations = [
    { ...row, id: 'a', name: 'Made here', forkMaker: made },
    { ...row, id: 'b', name: 'A wait', forkMaker: made, once: {} },
    { ...row, id: 'c', name: 'Already off', forkMaker: made, enabled: false },
    {
      ...row,
      id: 'd',
      name: "Another chat's",
      forkMaker: { kind: 'agent', session: 'x' } as const
    },
    {
      ...row,
      id: 'e',
      name: 'Runs here',
      bot: { botId: 'b1', runsIn: 'chat', resultsTo: 'chat', chat: { sessionId: CHAT } } as const
    }
  ]
  expect(automationsLeftBy({ automations }, { chat: CHAT }).map(({ name }) => name)).toEqual([
    'Made here',
    'Runs here'
  ])
})
