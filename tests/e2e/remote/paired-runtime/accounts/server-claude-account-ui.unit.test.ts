// BAD-1154: a paired server's Claude account, from home, through the real wiring: the real CLI
// entry (`main`, so dispatch picks the client from --environment), the E2EE WebSocket pairing, the
// server's real RPC methods and its real Claude account service.
// - The app's select handler goes through the renderer's runtime call and the desktop's environment
//   call, and `orca account list --environment` reads the new selection back.
// - `orca account which|move --environment` reach the server. They used to run on this machine.
//   The server's chat host is the one stand-in there (one idle chat, named so).
import '../../../../../src/shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../src/shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../src/shared/settings/global-settings-types'
import type { ClaudeRateLimitAccountsState } from '../../../../../src/shared/agent-accounts/managed-account-types'
import { createEmptyRateLimitState } from '../../../../../src/shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ClaudeSessionPin } from '../../../../../src/main/fork/claude-account-move/claude-session-account-pins'
import type { ClaudeAccountMoveService as MoveService } from '../../../../../src/main/fork/claude-account-move/claude-account-move-service'

const lab = vi.hoisted(() => ({ moveService: null as MoveService | null }))

vi.mock('../../../../../src/main/macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null
}))
vi.mock(
  '../../../../../src/main/fork/claude-account-move/claude-account-move-host',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    claudeAccountMoveService: () => lab.moveService
  })
)
vi.mock(
  '../../../../../src/main/runtime/rpc/methods/structured-sessions/creation/structured-agent-session-gate',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    ensureStructuredHostInstalled: async () => {}
  })
)

const { parsePairingCode } =
  await import('../../../../../src/shared/remote-runtime/pairing/pairing')
const { addEnvironmentFromPairingCode } =
  await import('../../../../../src/shared/remote-runtime/host-store/runtime-environment-store-operations')
const { OrcaRuntimeService } = await import('../../../../../src/main/runtime/orca-runtime')
const { OrcaRuntimeRpcServer } =
  await import('../../../../../src/main/runtime/rpc/server/runtime-rpc')
const { STATUS_METHODS } =
  await import('../../../../../src/main/runtime/rpc/methods/host-management/status')
const { ACCOUNT_METHODS } =
  await import('../../../../../src/main/runtime/rpc/methods/accounts/accounts')
const { FORK_CLAUDE_ACCOUNT_MOVE_METHODS } =
  await import('../../../../../src/main/runtime/rpc/methods/fork/fork-claude-account-move')
const { ClaudeAccountService } = await import('../../../../../src/main/claude-accounts/service')
const { claudeTokenAccountService } =
  await import('../../../../../src/main/fork/claude-token-accounts/claude-token-account-host')
const { ClaudeAccountMoveService } =
  await import('../../../../../src/main/fork/claude-account-move/claude-account-move-service')
const { installClaudeProfileRouter } =
  await import('../../../../../src/main/claude-accounts/profiles/routing/claude-profile-installed-router')
const { callRuntimeEnvironment } =
  await import('../../../../../src/main/runtime/environments/requests/runtime-environment-transport-routing')
const { agentSessionRecordFixture } =
  await import('../../../../../src/main/native-chat/testing/agent-session-record-test-fixture')
const { main } = await import('../../../../../src/cli/index')

const SERVER_HOST_NAME = 'server-machine'
const CHAT = 'chat-on-server'

let serverData: string
let home: string
let server: InstanceType<typeof OrcaRuntimeRpcServer>
let environmentId: string
let accounts: InstanceType<typeof ClaudeAccountService>
const pins = new Map<string, ClaudeSessionPin>()

function claudeAccountService(root: string): InstanceType<typeof ClaudeAccountService> {
  let settings: GlobalSettings = getDefaultSettings('/tmp')
  return new ClaudeAccountService(
    {
      getSettings: () => settings,
      updateSettings: (patch) => {
        settings = { ...settings, ...patch }
        return settings
      },
      updateSettingsAndFlush: async (patch) => {
        settings = { ...settings, ...patch }
        return settings
      }
    },
    {
      evictInactiveClaudeCache: vi.fn(),
      refreshForClaudeAccountChange: vi.fn(async () => createEmptyRateLimitState())
    },
    {
      router: {
        accountHome: (id: string) => join(root, id, 'home'),
        userConfigDir: () => join(root, 'personal'),
        systemDefaultHome: () => join(root, 'personal'),
        copiedLoginIntoSystemDefault: () => false,
        copiedLoginIntoSystemDefaultAsync: async () => false,
        coveredBySystemDefault: () => false,
        systemDefaultLoginAsync: async () => null,
        userHome: root
      },
      syncForCurrentSelection: vi.fn(async () => {}),
      publishAll: vi.fn(async () => {}),
      prepareAccountFolder: vi.fn(async (id: string) => ({
        configDir: join(root, id, 'home'),
        readPath: join(root, id, 'home')
      })),
      removeAccountFolder: vi.fn(async () => {}),
      getRuntimeConfigDir: () => '/unused'
    }
  )
}

/** The server's move service over its real account list; its chat host is a stand-in. */
function serverMoveService(): MoveService {
  const record = agentSessionRecordFixture({ sessionId: CHAT, location: { workspaceId: 'w1' } })
  const saved = (id: string) => accounts.listAccounts().accounts.find((a) => a.id === id)
  return new ClaudeAccountMoveService({
    hostName: SERVER_HOST_NAME,
    records: () => [record],
    record: (id) => (id === CHAT ? record : null),
    inView: () => true,
    summary: () => undefined,
    runningHome: () => undefined,
    launchHome: () => ({ home: join(serverData, 'personal'), accountId: null }),
    accountLabel: (id) => saved(id)?.email,
    route: (pin) =>
      pin === null
        ? { kind: 'system' }
        : saved(pin)
          ? { kind: 'account', accountId: pin, home: join(serverData, pin, 'home') }
          : null,
    systemHome: () => join(serverData, 'personal'),
    selectedAccountId: () => accounts.listAccounts().activeAccountId,
    sharesHistory: async () => true,
    prepareAccount: async () => {},
    pins: {
      get: (id) => (pins.has(id) ? (pins.get(id) ?? null) : undefined),
      set: async (id, pin) => {
        if (pin === undefined) {
          pins.delete(id)
        } else {
          pins.set(id, pin)
        }
      }
    },
    stopTurn: async () => true
  })
}

beforeAll(async () => {
  serverData = mkdtempSync(join(tmpdir(), 'server-claude-ui-server-'))
  home = mkdtempSync(join(tmpdir(), 'server-claude-ui-home-'))
  installClaudeProfileRouter({
    runTokenCommand: async () => ({ ok: true, value: 'stub-value' })
  } as never)
  accounts = claudeAccountService(serverData)
  await claudeTokenAccountService().addTokenAccount({
    name: 'Account A',
    kind: 'oauth-token',
    command: 'stub'
  })
  await claudeTokenAccountService().addTokenAccount({
    name: 'Account B',
    kind: 'api-key',
    command: 'stub'
  })
  lab.moveService = serverMoveService()

  const runtime = new OrcaRuntimeService()
  runtime.parts.host.accounts.setServices({
    claudeAccounts: accounts,
    codexAccounts: {
      listAccounts: async () => ({ accounts: [], activeAccountId: null }),
      onAccountRenamed: () => () => {}
    },
    rateLimits: {
      getAccountRefreshGenerations: () => [0, 0],
      getState: async () => createEmptyRateLimitState(),
      getStateForAccountStream: async () => ({
        rateLimits: createEmptyRateLimitState(),
        usageRevision: 0
      })
    }
  } as never)
  server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: serverData,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...STATUS_METHODS, ...ACCOUNT_METHODS, ...FORK_CLAUDE_ACCOUNT_MOVE_METHODS]
  })
  await server.start()
  const offer = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'Home' })
  if (!offer.available || !parsePairingCode(offer.pairingUrl)) {
    throw new Error('WebSocket pairing unavailable')
  }
  environmentId = addEnvironmentFromPairingCode(home, {
    name: 'build-box',
    pairingCode: offer.pairingUrl
  }).id

  // The desktop's preload bridge: the renderer's environment call lands on the same main-process
  // call the IPC handler makes.
  const call = (args: { selector: string; method: string; params?: unknown; timeoutMs?: number }) =>
    callRuntimeEnvironment(home, args.selector, args.method, args.params, args.timeoutMs)
  vi.stubGlobal('window', {
    setTimeout,
    clearTimeout,
    api: { runtimeEnvironments: { call, getStatus: call } }
  })
  // The CLI at home: no Orca of its own runs here, so a command that stays local fails.
  vi.stubEnv('ORCA_USER_DATA_PATH', home)
  for (const name of ['ENVIRONMENT', 'PAIRING_CODE', 'REMOTE_PAIRING', 'AGENT_SESSION_ID']) {
    vi.stubEnv(`ORCA_${name}`, '')
  }
}, 60_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  installClaudeProfileRouter(undefined)
  await server?.stop()
  for (const dir of [serverData, home]) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** `orca <args> --environment build-box --json` from home; the result it prints. */
async function orcaOnServer<T>(...args: string[]): Promise<T> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  process.exitCode = 0
  try {
    await main([...args, '--environment', 'build-box', '--json'], home)
    if (process.exitCode) {
      throw new Error(
        `orca ${args.join(' ')} failed: ${[...error.mock.calls, ...stderr.mock.calls].join(' ')}`
      )
    }
    return JSON.parse(String(log.mock.calls.at(-1)?.[0])).result as T
  } finally {
    log.mockRestore()
    error.mockRestore()
    stderr.mockRestore()
    process.exitCode = 0
  }
}

const listOnServer = () =>
  orcaOnServer<ClaudeRateLimitAccountsState>('account', 'list', '--agent', 'claude')

// Pairs a real server over E2EE WebSocket and runs the real CLI entry against it.
it("selects a paired server's Claude account from the app, and the CLI reads it there", async () => {
  const { hostSelectedClaudeAccountId, selectServerClaudeAccount } =
    await import('../../../../../src/renderer/src/fork/server-claude-accounts/server-claude-account-select')
  const before = await listOnServer()
  const accountB = before.accounts.find((account) => account.email === 'Account B')!
  expect(hostSelectedClaudeAccountId(before)).toBeNull()

  const after = await selectServerClaudeAccount(environmentId, accountB.id, before)
  expect(hostSelectedClaudeAccountId(after)).toBe(accountB.id)
  expect(accounts.listAccounts().activeAccountId).toBe(accountB.id)
  expect(hostSelectedClaudeAccountId(await listOnServer())).toBe(accountB.id)

  await selectServerClaudeAccount(environmentId, null, after)
  expect(hostSelectedClaudeAccountId(await listOnServer())).toBeNull()
}, 60_000)

// Pairs a real server over E2EE WebSocket and runs the real CLI entry against it.
it('account which and move with --environment act on the server', async () => {
  type Which = { host: string; sessions: { sessionId: string; accountId: string | null }[] }
  const which = await orcaOnServer<Which>('account', 'which', '--session', CHAT)
  expect(which.host).toBe(SERVER_HOST_NAME)
  expect(which.sessions).toMatchObject([{ sessionId: CHAT, accountId: null }])

  const accountA = accounts.listAccounts().accounts.find((a) => a.email === 'Account A')!
  const moved = await orcaOnServer<{ host: string; results: { status: string }[] }>(
    'account',
    'move',
    'Account A',
    '--session',
    CHAT
  )
  expect(moved).toMatchObject({ host: SERVER_HOST_NAME, results: [{ status: 'moved' }] })
  expect(pins.get(CHAT)).toBe(accountA.id)
  const after = await orcaOnServer<Which>('account', 'which', '--session', CHAT)
  expect(after.sessions[0]?.accountId).toBe(accountA.id)
}, 60_000)
