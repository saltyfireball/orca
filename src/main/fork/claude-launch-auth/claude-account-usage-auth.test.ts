// BAD-2201: a chat's usage panel counts the auth the chat runs on, not a key the shell exports.
// The real panel reader, account router, login check and usage fetch; only the login shell's capture
// and the usage endpoint are stand-ins. Made-up values only.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { shell } = vi.hoisted(() => {
  const shell: { env: Record<string, string> } = { env: {} }
  return { shell }
})
vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ prepareProfile: async () => {} })
}))
// The login check reads a temp folder's credentials file, never this machine's Keychain.
vi.mock('../../claude-accounts/runtime-auth/keychain', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readActiveClaudeKeychainCredentialsStrict: async () => null
}))
vi.mock('../../shell-environment/login-shell-environment', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  captureLoginShellEnvironment: async () => ({ status: 'captured', env: { ...shell.env } }),
  resolveLoginShellEnvironment: async () => ({ ...shell.env })
}))

import type { ClaudeManagedAccount } from '#shared/agent-accounts/managed-account-types'
import {
  ClaudeProfileRouter,
  type ClaudeProfileRouterSettings
} from '../../claude-accounts/profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { setMainHttpClient } from '../../network/http-client'
import { fetchActiveClaudeRateLimits } from '../../rate-limits/providers/claude/claude-active-usage-fetch'
import { readClaudeAccountUsage } from '../../runtime/rpc/methods/structured-sessions/catalog/claude-session-account-usage'

const LOGIN_TOKEN = 'login-access-222'
const ACCOUNT_TOKEN = 'account-token-111111'
const EXPORTED = {
  ANTHROPIC_API_KEY: 'shell-key-444444',
  ANTHROPIC_AUTH_TOKEN: 'shell-bearer-555555'
}
const BILLING = { kind: 'billing', method: 'apiKey' }
const roots: string[] = []
let bearers: (string | null)[] = []

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stand-ins only; each carries every field its caller reads.
  return value as T
}

function tokenAccount(root: string): ClaudeManagedAccount {
  const script = join(root, 'token.sh')
  writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' '${ACCOUNT_TOKEN}'\n`)
  chmodSync(script, 0o755)
  return {
    id: 't1',
    email: 'Account t1',
    managedAuthPath: '/unused',
    managedAuthRuntime: 'host',
    authMethod: 'unknown',
    tokenAuth: { kind: 'oauth-token', command: `sh '${script}'` },
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

/** A host whose shell exports `exported`, with or without a claude.ai login of its own. */
function host(options: {
  exported: Record<string, string>
  login?: boolean
  token?: boolean
  claudeEnv?: Record<string, string>
}) {
  const root = mkdtempSync(join(tmpdir(), 'claude-account-usage-auth-'))
  roots.push(root)
  const home = join(root, 'home')
  mkdirSync(join(home, '.claude'), { recursive: true })
  if (options.login) {
    writeFileSync(
      join(home, '.claude', '.credentials.json'),
      JSON.stringify({
        claudeAiOauth: {
          accessToken: LOGIN_TOKEN,
          refreshToken: 'login-r-333',
          expiresAt: 4_102_444_800_000,
          scopes: ['user:inference', 'user:profile'],
          subscriptionType: 'max'
        }
      })
    )
  }
  shell.env = { HOME: home, PATH: process.env.PATH ?? '', ...options.exported }
  const selected = options.token ? 't1' : null
  const settings = {
    claudeManagedAccounts: options.token ? [tokenAccount(root)] : [],
    activeClaudeManagedAccountId: selected,
    activeClaudeManagedAccountIdsByRuntime: { host: selected, wsl: {} },
    agentStatusHooksEnabled: false,
    disabledTuiAgents: [],
    agentDefaultEnv: options.claudeEnv ? { claude: options.claudeEnv } : {}
  }
  const router = new ClaudeProfileRouter({
    getSettings: () => stub<ClaudeProfileRouterSettings>(settings),
    dataRoot: join(root, 'data'),
    userHome: home,
    env: { PATH: process.env.PATH ?? '', HOME: home }
  })
  installClaudeProfileRouter(router)
  const panel = () =>
    readClaudeAccountUsage(
      stub({
        host: { deps: { store: { getRecord: () => null, hostId: 'local' } } },
        record: agentSessionRecordFixture({
          sessionId: 'chat-usage',
          provider: 'claude',
          accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: join(home, '.claude') }
        }),
        runtime: {
          parts: {
            host: {
              requireStore: () => ({ getSettings: () => settings }),
              accounts: { usageRateLimits: () => undefined }
            }
          }
        },
        signal: new AbortController().signal
      })
    )
  return { router, panel }
}

describe.skipIf(process.platform === 'win32')('the usage panel and a key the shell exports', () => {
  beforeEach(() => {
    bearers = []
    setMainHttpClient({
      fetch: async (_url, init) => {
        bearers.push(new Headers(init?.headers).get('authorization'))
        return new Response(JSON.stringify({ five_hour: { utilization: 91, resets_at: null } }), {
          status: 200
        })
      },
      proxySession: () => null
    })
  })
  afterEach(() => {
    installClaudeProfileRouter(undefined)
    setMainHttpClient(null)
    for (const dir of roots.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('shows the limits of the login the chat runs on, in the panel and in the status bar', async () => {
    const { router, panel } = host({ exported: EXPORTED, login: true })
    expect(await panel()).toMatchObject({
      status: 'ok',
      account: { kind: 'system' },
      rateLimits: { status: 'ok', session: { usedPercent: 91 } }
    })
    expect(
      await fetchActiveClaudeRateLimits({ authPreparation: router.preparation() })
    ).toMatchObject({ status: 'ok', session: { usedPercent: 91 } })
    expect(new Set(bearers)).toEqual(new Set([`Bearer ${LOGIN_TOKEN}`]))
  })

  it('shows a token account chosen in Orca on a host with no login, not billing', async () => {
    const { panel } = host({ exported: EXPORTED, token: true })
    expect(await panel()).toMatchObject({
      account: { kind: 'managed' },
      rateLimits: { status: 'ok' }
    })
    expect(bearers).toEqual([`Bearer ${ACCOUNT_TOKEN}`])
  })

  it.each([
    ['a key set in Orca', { exported: {}, login: true, claudeEnv: { ANTHROPIC_API_KEY: 'set-6' } }],
    [
      'a gateway the shell exports with its key',
      { exported: { ...EXPORTED, ANTHROPIC_BASE_URL: 'https://gateway.example.test' }, login: true }
    ],
    ['the shell key on a host with no login, which its chats use', { exported: EXPORTED }]
  ])('still says billing for %s', async (_name, options) => {
    expect(await host(options).panel()).toMatchObject({ account: BILLING })
    expect(bearers).toEqual([])
  })
})
