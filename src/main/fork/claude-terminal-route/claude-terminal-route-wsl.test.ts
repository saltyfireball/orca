// BAD-1372 on a Windows host's WSL distro: plain WSL terminals read a guest pointer of their own,
// which skips a token account whose guest folder has no claude.ai login; agent launches keep the
// stock pointer. The guest is a temp folder reached through a stand-in for the UNC share and for
// wsl.exe (this test runs on any OS). Made-up names only.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'

const DISTRO = 'Demo'
const UNC = `\\\\wsl.localhost\\${DISTRO}`
let guest = ''

/** The guest folder behind a `\\wsl.localhost\Demo\...` path. */
function onGuest(path: string): string {
  return path.startsWith(UNC) ? join(guest, ...path.slice(UNC.length).split('\\')) : path
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>()
  return {
    ...real,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every argument goes to the real readFile; only a guest path is moved.
    readFile: ((path: string, ...rest: never[]) =>
      real.readFile(onGuest(String(path)), ...rest)) as typeof real.readFile,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real lstat gets the path; only a guest path is moved.
    lstat: ((path: string) => real.lstat(onGuest(String(path)))) as typeof real.lstat
  }
})
vi.mock('../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getWslHomeAsync: async () => `${UNC}\\home\\user`
}))
vi.mock('../../claude-accounts/profiles/wsl/claude-profile-wsl-setup', () => ({
  runWslClaudeProfileSetup: async () => {}
}))
// wsl.exe: the pointer write script, run against the guest folder.
vi.mock('../../wsl/execution/wsl-runner', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runWslProcess: async (spec: { script?: string; args?: string[]; input?: string }) => {
    const [target, second] = (spec.args ?? []).map((arg) => join(guest, arg))
    if (spec.script?.includes('cat >')) {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, spec.input ?? '')
    } else if (spec.script?.startsWith('rm -f')) {
      rmSync(target, { force: true })
      if (second) {
        rmSync(second, { force: true })
      }
    }
    return { code: 0, stdout: '', stderr: '', timedOut: false }
  }
}))

import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { ClaudeProfileRouterSettings } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { ClaudeWslProfileRouter } from '../../claude-accounts/profiles/wsl/claude-profile-wsl-router'
import { wslClaudeProfilePointer } from '../../claude-accounts/profiles/wsl/claude-profile-wsl-paths'
import { claudeTerminalPointerPath } from './claude-terminal-route'

const DATA_ROOT = '/data/Blackfish'

/** A test stand-in that carries only the fields the code under test reads. */
function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stand-ins only; each carries every field its caller reads.
  return value as T
}

function account(id: string, token: boolean): ClaudeManagedAccount {
  return {
    id,
    email: `Account ${id}`,
    managedAuthPath: '/unused',
    managedAuthRuntime: 'wsl',
    wslDistro: DISTRO,
    authMethod: 'unknown',
    ...(token ? { tokenAuth: { kind: 'oauth-token' as const, command: 'unused' } } : {}),
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

function routerFor(selected: ClaudeManagedAccount): ClaudeWslProfileRouter {
  const settings = stub<ClaudeProfileRouterSettings>({
    claudeManagedAccounts: [selected],
    activeClaudeManagedAccountId: null,
    activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { [DISTRO]: selected.id } },
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  })
  return new ClaudeWslProfileRouter({
    getSettings: () => settings,
    dataRoot: DATA_ROOT
  })
}

function pointers(): { agent: string; terminal: string } {
  const agent = join(guest, 'home', 'user', wslClaudeProfilePointer(DATA_ROOT))
  return {
    agent: readFileSync(agent, 'utf8'),
    terminal: readFileSync(claudeTerminalPointerPath(agent), 'utf8')
  }
}

beforeEach(() => {
  guest = mkdtempSync(join(tmpdir(), 'claude-terminal-route-wsl-'))
})

afterEach(() => {
  rmSync(guest, { recursive: true, force: true })
})

describe('plain WSL terminals and the selected Claude account', () => {
  it('a token account with no guest login: agents follow it, plain terminals do not', async () => {
    const router = routerFor(account('t1', true))
    const launch = await router.prepareLaunch(DISTRO)
    const home = launch.envPatch.CLAUDE_CONFIG_DIR
    expect(home).toContain('t1')
    expect(pointers()).toEqual({ agent: home, terminal: '' })
  })

  it('a token account whose guest folder has a claude.ai login: plain terminals follow it', async () => {
    const router = routerFor(account('t1', true))
    const home = (await router.prepareLaunch(DISTRO)).envPatch.CLAUDE_CONFIG_DIR ?? ''
    mkdirSync(join(guest, home), { recursive: true })
    writeFileSync(
      join(guest, home, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'login-access-222', refreshToken: 'r-333' } })
    )
    await router.publish(DISTRO)
    expect(pointers()).toEqual({ agent: home, terminal: home })
  })

  it('a browser account: plain terminals follow it as before', async () => {
    const router = routerFor(account('b1', false))
    await router.publish(DISTRO)
    const { agent, terminal } = pointers()
    expect(agent).toContain('b1')
    expect(terminal).toBe(agent)
  })
})
