// BAD-1372: with a token account selected, a plain terminal (a shell the user types in) followed
// that account's folder, where a typed `claude` has no login and fell back to whatever auth the
// shell had. Through the real headless runtime (`orca serve`'s PTY wiring) and a real login shell
// running Orca's `claude` function, a stand-in claude records the env it got. Made-up values only.
// Each test fails without the fix.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as AgentViewModule from '../../claude/agent-view/agent-view-service'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))
// The account folders get no agent view plugin; terminals use the real service.
vi.mock('../../claude/agent-view/agent-view-service', async (importOriginal) => {
  const real = await importOriginal<typeof AgentViewModule>()
  return {
    ...real,
    getClaudeAgentViewService: (...args: Parameters<typeof real.getClaudeAgentViewService>) =>
      Object.assign(real.getClaudeAgentViewService(...args), { prepareProfile: async () => {} })
  }
})
// The login check reads a temp folder's credentials file, never this machine's Keychain.
vi.mock('../../claude-accounts/runtime-auth/keychain', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readActiveClaudeKeychainCredentialsStrict: async () => null
}))

import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import {
  ClaudeProfileRouter,
  type ClaudeProfileRouterSettings
} from '../../claude-accounts/profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeTerminalLoginCache } from './claude-terminal-route'

const SHELL_TOKEN = 'shell-profile-token-000000'
const ACCOUNT_TOKEN = 'account-token-111111'
const started: number[] = []
let root = ''
let work = ''

/** A test stand-in that carries only the fields the code under test reads. */
function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stand-ins only; each carries every field its caller reads.
  return value as T
}

function script(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

function account(id: string, command?: string): ClaudeManagedAccount {
  return {
    id,
    email: `Account ${id}`,
    managedAuthPath: '/unused',
    managedAuthRuntime: 'host',
    authMethod: 'unknown',
    ...(command ? { tokenAuth: { kind: 'oauth-token' as const, command } } : {}),
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

function tokenCommand(): string {
  return `sh '${script(join(root, 'token.sh'), `printf '%s\\n' '${ACCOUNT_TOKEN}'`)}'`
}

function signIn(folder: string): void {
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'login-access-222', refreshToken: 'r-333' } })
  )
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'claude-terminal-route-data-'))
  root = mkdtempSync(join(tmpdir(), 'claude-terminal-route-'))
  work = join(root, 'work')
  mkdirSync(work)
  const home = join(root, 'home')
  mkdirSync(home)
  // A claude that writes the env it got, then a separator, to claude-env.txt.
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const out = join(root, 'claude-env.txt')
  script(
    join(bin, 'claude'),
    `env | grep -E '^(CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN)=' >> '${out}'\necho --- >> '${out}'`
  )
  vi.stubEnv('HOME', home)
  vi.stubEnv('SHELL', '/bin/bash')
  vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`)
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', undefined)
})

afterEach(async () => {
  for (const pid of started.splice(0)) {
    try {
      process.kill(pid)
    } catch {
      // Already gone.
    }
  }
  installClaudeProfileRouter(undefined)
  vi.unstubAllEnvs()
  // The PTY IPC session is process-wide since v1.4.310; each test's runtime installs its own.
  const { disposePtyIpc } = await import('../../ipc/pty/register-handlers')
  disposePtyIpc()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(root, { recursive: true, force: true })
})

function routerFor(accounts: ClaudeManagedAccount[], selected: string): ClaudeProfileRouter {
  const settings = stub<ClaudeProfileRouterSettings>({
    claudeManagedAccounts: accounts,
    activeClaudeManagedAccountId: selected,
    activeClaudeManagedAccountIdsByRuntime: { host: selected, wsl: {} },
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  })
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: join(root, 'data'),
    userHome: join(root, 'home'),
    env: { PATH: process.env.PATH ?? '', HOME: join(root, 'home') },
    runSetup: async ({ profile }) => {
      mkdirSync(profile.home, { recursive: true })
      writeFileSync(join(profile.home, '..', 'profile.json'), '{}')
      return stub<never>({ outcome: 'prepared', surfaces: {}, warnings: [] })
    }
  })
  installClaudeProfileRouter(router)
  return router
}

/** The real headless runtime, its Claude launches prepared by `router` as `orca serve` does. */
async function headlessRuntime(router: ClaudeProfileRouter) {
  const store = createStore()
  store.addRepo(
    stub({
      id: 'r1',
      path: work,
      displayName: 'demo',
      badgeColor: '#fff',
      addedAt: 1,
      kind: 'folder'
    })
  )
  const { OrcaRuntimeService } = await import('../../runtime/orca-runtime')
  const { registerHeadlessPtyRuntime } = await import('../../ipc/pty/register-headless-runtime')
  const runtime = new OrcaRuntimeService(stub(store))
  await registerHeadlessPtyRuntime(
    runtime,
    undefined,
    () => stub(store.getSettings()),
    () => router.prepareLaunch(),
    stub(store)
  )
  return runtime
}

type Runtime = Awaited<ReturnType<typeof headlessRuntime>>

/** Each stand-in claude run's recorded lines; waits for `count` runs. */
function claudeRuns(count: number): Promise<string[][]> {
  const out = join(root, 'claude-env.txt')
  return vi.waitFor(
    () => {
      const runs = readFileSync(out, 'utf8').split('---\n').slice(0, -1)
      expect(runs.length).toBeGreaterThanOrEqual(count)
      return runs.map((run) => run.split('\n').filter(Boolean).sort())
    },
    { timeout: 20_000, interval: 100 }
  )
}

/** The pane's HOME, the stand-in claude on PATH, and a token in the shell's own env, as on a
 *  server whose System default signs in only through it. */
function paneEnv(): Record<string, string> {
  return {
    HOME: join(root, 'home'),
    PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
    CLAUDE_CODE_OAUTH_TOKEN: SHELL_TOKEN
  }
}

/** The login shell puts the host's own folders first, so the line puts the stand-in ahead again. */
function claudeLine(): string {
  return `export PATH='${join(root, 'bin')}':"$PATH"; claude`
}

/** A plain terminal, where the user then types `claude` at the prompt. */
async function typedClaude(runtime: Runtime): Promise<void> {
  const made = stub<{ processId: number; handle: string }>(
    await runtime.parts.launches.createTerminal(`id:r1::${work}`, { env: paneEnv() })
  )
  started.push(made.processId)
  // Typed at the shell's prompt, once its startup files have run.
  await vi.waitFor(
    async () => {
      const read = await runtime.parts.queries.readTerminal(made.handle, {
        screen: true,
        limit: 40
      })
      expect(read.tail.join('\n')).toMatch(/\$\s*$/)
    },
    { timeout: 20_000, interval: 100 }
  )
  await runtime.parts.input.sendTerminal(
    made.handle,
    { text: `${claudeLine()}\r` },
    { inputKind: 'driving' }
  )
}

/** An agent launch Orca makes in a pane for the selected account. */
async function agentLaunch(runtime: Runtime): Promise<void> {
  const made = stub<{ processId: number }>(
    await runtime.parts.launches.createTerminal(`id:r1::${work}`, {
      command: claudeLine(),
      env: paneEnv()
    })
  )
  started.push(made.processId)
}

describe.skipIf(process.platform === 'win32')(
  'plain terminals and the selected Claude account',
  () => {
    // Real login shells in real PTYs, started by the real runtime, take seconds.
    it('a token account: a typed claude runs on the shell, an agent launch on the account', async () => {
      const router = routerFor([account('t1', tokenCommand())], 't1')
      const home = router.accountHome('t1')
      await router.prepareLaunch()
      const runtime = await headlessRuntime(router)

      await typedClaude(runtime)
      expect(await claudeRuns(1)).toEqual([[`CLAUDE_CODE_OAUTH_TOKEN=${SHELL_TOKEN}`]])

      await agentLaunch(runtime)
      expect((await claudeRuns(2))[1]).toEqual([
        `CLAUDE_CODE_OAUTH_TOKEN=${ACCOUNT_TOKEN}`,
        `CLAUDE_CONFIG_DIR=${home}`
      ])
    }, 60_000)

    // Real login shells in real PTYs, started by the real runtime, take seconds.
    it('a token account whose folder has its own claude.ai login: a typed claude follows it', async () => {
      const router = routerFor([account('t1', tokenCommand())], 't1')
      const home = router.accountHome('t1')
      signIn(home)
      // The pointer follows once the login check the launch started has answered.
      await router.prepareLaunch()
      await vi.waitFor(() => expect(readFileSync(router.terminal.pointerPath, 'utf8')).toBe(home))
      const runtime = await headlessRuntime(router)

      await typedClaude(runtime)
      // Upstream 1.4.304: a claude routed into an account folder drops the shell's token, so the
      // folder's login is the one it runs on.
      expect(await claudeRuns(1)).toEqual([[`CLAUDE_CONFIG_DIR=${home}`]])
    }, 60_000)

    // Real login shells in real PTYs, started by the real runtime, take seconds.
    it('a browser account: a typed claude follows its folder as before', async () => {
      const router = routerFor([account('b1')], 'b1')
      const home = router.accountHome('b1')
      await router.prepareLaunch()
      const runtime = await headlessRuntime(router)

      await typedClaude(runtime)
      // Upstream 1.4.304: a claude routed into an account folder drops the shell's token, so the
      // folder's login is the one it runs on.
      expect(await claudeRuns(1)).toEqual([[`CLAUDE_CONFIG_DIR=${home}`]])
    }, 60_000)
  }
)

describe('the terminal login cache', () => {
  it('reads no login until its check answers, then tells the pointer once', async () => {
    const changed = vi.fn()
    let answer = true
    const cache = new ClaudeTerminalLoginCache(changed, async () => answer)
    expect(cache.loggedIn('/a')).toBe(false)
    await cache.refresh('/a')
    expect(cache.loggedIn('/a')).toBe(true)
    expect(changed).toHaveBeenCalledTimes(1)
    answer = false
    await cache.refresh('/a')
    expect(cache.loggedIn('/a')).toBe(false)
    expect(changed).toHaveBeenCalledTimes(2)
  })
})
