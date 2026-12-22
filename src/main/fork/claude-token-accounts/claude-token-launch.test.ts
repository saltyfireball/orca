// BAD-906: a token account through the real launch path (router -> prepareClaudeLaunchAccount ->
// env) with a stub command in place of any secret store. Each test fails if the fix is undone.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ prepareProfile: async () => {} })
}))

import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { ClaudeTokenAuth } from '../../../shared/fork/claude-token-accounts'
import {
  ClaudeProfileRouter,
  type ClaudeProfileRouterSettings
} from '../../claude-accounts/profiles/routing/claude-profile-router'
import { prepareClaudeLaunchAccount } from '../../claude/structured/launch/claude-launch-account'
import { forkPinnedClaudeLaunchAccount } from '../claude-account-move/claude-pinned-launch'
import { addClaudeTokenAccount } from './claude-token-account-registration'
import { claudeTokenStatus } from './claude-token-status'

const VALUE = 'stub-value-0123456789'
const roots: string[] = []

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-token-'))
  roots.push(dir)
  return dir
}

/** A command that prints VALUE, or fails after printing it on stderr. */
function stubCommand(root: string, behavior: 'print' | 'fail' | 'empty'): string {
  const script = join(root, `stub-${behavior}.sh`)
  const body = {
    print: `printf '%s\\n' '${VALUE}'`,
    fail: `echo 'denied for ${VALUE}' >&2\nexit 3`,
    empty: 'exit 0'
  }[behavior]
  writeFileSync(script, `#!/bin/sh\n${body}\n`)
  chmodSync(script, 0o755)
  return `sh '${script}'`
}

function account(id: string, tokenAuth?: ClaudeTokenAuth): ClaudeManagedAccount {
  return {
    id,
    email: `Account ${id}`,
    managedAuthPath: '/unused',
    managedAuthRuntime: 'host',
    authMethod: 'unknown',
    ...(tokenAuth ? { tokenAuth } : {}),
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

function routerFor(root: string, accounts: ClaudeManagedAccount[], selected: string | null) {
  const settings: ClaudeProfileRouterSettings = {
    claudeManagedAccounts: accounts,
    activeClaudeManagedAccountId: selected,
    activeClaudeManagedAccountIdsByRuntime: { host: selected, wsl: {} },
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  } as ClaudeProfileRouterSettings
  return new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: join(root, 'data'),
    userHome: join(root, 'home'),
    env: { PATH: process.env.PATH ?? '' },
    runSetup: async ({ profile }) => {
      mkdirSync(profile.home, { recursive: true })
      writeFileSync(join(profile.home, '..', 'profile.json'), '{}')
      return { outcome: 'prepared', surfaces: {}, warnings: [] } as never
    }
  })
}

async function rejection(work: Promise<unknown>): Promise<Error> {
  try {
    await work
  } catch (error) {
    return error as Error
  }
  throw new Error('Expected the work to fail')
}

describe.skipIf(process.platform === 'win32')('token account launches', () => {
  let logs: string[]
  beforeEach(() => {
    logs = []
    for (const level of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map(String).join(' '))
      })
    }
  })
  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of roots.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sets only the subscription token and drops every other auth variable', async () => {
    const root = tmp()
    const command = stubCommand(root, 'print')
    const router = routerFor(root, [account('a1', { kind: 'oauth-token', command })], 'a1')
    const env: Record<string, string> = {
      PATH: '/usr/bin',
      ANTHROPIC_API_KEY: 'ambient-key',
      ANTHROPIC_AUTH_TOKEN: 'ambient-auth',
      CLAUDE_CODE_OAUTH_TOKEN: 'ambient-old',
      AWS_BEARER_TOKEN_BEDROCK: 'ambient-bedrock'
    }
    const recipe = await prepareClaudeLaunchAccount(router, env, join(root, 'unused'))
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(VALUE)
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(env.AWS_BEARER_TOKEN_BEDROCK).toBeUndefined()
    expect(env.PATH).toBe('/usr/bin')
    expect(recipe).toMatchObject({ route: 'managed', accountId: 'a1' })
    expect(env.CLAUDE_CONFIG_DIR).toContain('a1')
    expect(claudeTokenStatus('a1').state).toBe('ok')
  })

  it('sets only the API key for an api-key account', async () => {
    const root = tmp()
    const command = stubCommand(root, 'print')
    const router = routerFor(root, [account('k1', { kind: 'api-key', command })], 'k1')
    const env: Record<string, string> = { CLAUDE_CODE_OAUTH_TOKEN: 'ambient-old' }
    await prepareClaudeLaunchAccount(router, env, join(root, 'unused'))
    expect(env.ANTHROPIC_API_KEY).toBe(VALUE)
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  })

  it('refuses the launch plainly when the command fails, without showing the value', async () => {
    const root = tmp()
    const command = stubCommand(root, 'fail')
    const router = routerFor(root, [account('f1', { kind: 'oauth-token', command })], 'f1')
    const env: Record<string, string> = { ANTHROPIC_API_KEY: 'ambient-key' }
    const error = await rejection(prepareClaudeLaunchAccount(router, env, join(root, 'unused')))
    expect(error.message).toContain('Account f1')
    expect(error.message).toContain('code 3')
    expect(error.message).not.toContain(VALUE)
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    const status = claudeTokenStatus('f1')
    expect(status.state).toBe('failed')
    expect(JSON.stringify(status)).not.toContain(VALUE)
    expect(logs.join('\n')).not.toContain(VALUE)
  })

  it('says so when the command prints nothing', async () => {
    const root = tmp()
    const command = stubCommand(root, 'empty')
    const router = routerFor(root, [account('e1', { kind: 'oauth-token', command })], 'e1')
    await expect(prepareClaudeLaunchAccount(router, {}, join(root, 'unused'))).rejects.toThrow(
      'printed nothing'
    )
  })

  it('leaves a launch on a browser-login account alone', async () => {
    const root = tmp()
    const router = routerFor(root, [], null)
    const env: Record<string, string> = { ANTHROPIC_API_KEY: 'ambient-key' }
    await prepareClaudeLaunchAccount(router, env, join(root, 'unused'))
    expect(env.ANTHROPIC_API_KEY).toBe('ambient-key')
  })

  it('gives a chat pinned to a token account its own value', async () => {
    const root = tmp()
    const command = stubCommand(root, 'print')
    const router = routerFor(root, [account('p1', { kind: 'oauth-token', command })], null)
    const env: Record<string, string> = { ANTHROPIC_API_KEY: 'ambient-key' }
    const recipe = await forkPinnedClaudeLaunchAccount(router, env, 'session-1', {
      get: () => 'p1'
    })
    expect(recipe).toMatchObject({ route: 'managed', accountId: 'p1' })
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(VALUE)
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
  })

  it('saves only the kind and the command when an account is added', async () => {
    const root = tmp()
    const command = stubCommand(root, 'print')
    const saved: ClaudeManagedAccount[][] = []
    const router = routerFor(root, [], null)
    const state = { claudeManagedAccounts: [] as ClaudeManagedAccount[] }
    await addClaudeTokenAccount(
      {
        selection: {
          list: () => ({ accounts: [], activeAccountId: null }),
          saveSettings: (patch: { claudeManagedAccounts?: ClaudeManagedAccount[] }) => {
            state.claudeManagedAccounts = patch.claudeManagedAccounts ?? []
            saved.push(state.claudeManagedAccounts)
          }
        } as never,
        settings: () => state,
        runtimeAuth: {
          prepareAccountFolder: async () => ({ configDir: '/c', readPath: '/c' }),
          removeAccountFolder: async () => {},
          syncForCurrentSelection: async () => {}
        },
        router,
        select: async () => ({ accounts: [], activeAccountId: null })
      },
      { name: 'Work', kind: 'oauth-token', command }
    )
    expect(saved).toHaveLength(1)
    expect(saved[0][0].tokenAuth).toEqual({ kind: 'oauth-token', command })
    expect(JSON.stringify(saved)).not.toContain(VALUE)
    expect(claudeTokenStatus(saved[0][0].id).state).toBe('ok')
  })

  it('adds nothing when the command does not answer', async () => {
    const root = tmp()
    const command = stubCommand(root, 'fail')
    const router = routerFor(root, [], null)
    const saveSettings = vi.fn()
    const error = await rejection(
      addClaudeTokenAccount(
        {
          selection: { list: vi.fn(), saveSettings } as never,
          settings: () => ({ claudeManagedAccounts: [] }),
          runtimeAuth: {} as never,
          router,
          select: vi.fn()
        },
        { name: 'Work', kind: 'api-key', command }
      )
    )
    expect(error.message).toContain('nothing was added')
    expect(error.message).not.toContain(VALUE)
    expect(saveSettings).not.toHaveBeenCalled()
  })
})
