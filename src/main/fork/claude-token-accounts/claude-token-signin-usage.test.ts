// BAD-940: a token account whose command answered is signed in, and its usage says what is true.
// The sign-in check runs the real catalog probe and the usage runs the real fetch; only the CLI's
// reply and the usage endpoint are stubbed, and the value comes from a stub command.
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
import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  ClaudeProfileRouter,
  type ClaudeProfileRouterSettings
} from '../../claude-accounts/profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeAccountUsagePreparation } from '../../claude-accounts/profiles/routing/claude-account-usage-preparation'
import { createClaudeModelCatalogProbe } from '../../claude/model-catalog/claude-model-catalog-probe'
import { fetchActiveClaudeRateLimits } from '../../rate-limits/providers/claude/claude-active-usage-fetch'
import { setMainHttpClient } from '../../network/http-client'
import { getProviderUsageStatusLabel } from '../../../shared/agent-usage/status-copy/usage-error-copy'

const VALUE = 'stub-value-0123456789'
const roots: string[] = []

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-token-signin-'))
  roots.push(dir)
  return dir
}

function stubCommand(root: string, behavior: 'print' | 'fail'): string {
  const script = join(root, `stub-${behavior}.sh`)
  writeFileSync(
    script,
    `#!/bin/sh\n${behavior === 'print' ? `printf '%s\\n' '${VALUE}'` : 'exit 3'}\n`
  )
  chmodSync(script, 0o755)
  return `sh '${script}'`
}

function account(id: string, tokenAuth: ClaudeTokenAuth): ClaudeManagedAccount {
  return {
    id,
    email: `Account ${id}`,
    managedAuthPath: '/unused',
    managedAuthRuntime: 'host',
    authMethod: 'unknown',
    tokenAuth,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

function routerFor(root: string, accounts: ClaudeManagedAccount[], selected: string) {
  const settings = {
    claudeManagedAccounts: accounts,
    activeClaudeManagedAccountId: selected,
    activeClaudeManagedAccountIdsByRuntime: { host: selected, wsl: {} },
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  } as ClaudeProfileRouterSettings
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: join(root, 'data'),
    userHome: join(root, 'home'),
    env: { PATH: process.env.PATH ?? '' },
    runSetup: async ({ profile }) => {
      mkdirSync(profile.home, { recursive: true })
      return { outcome: 'prepared', surfaces: {}, warnings: [] } as never
    }
  })
  installClaudeProfileRouter(router)
  return router
}

/** A CLI that reports no credential unless its environment carries the account's token or key. */
function cliReply(env: Record<string, string | undefined>): string {
  const signedIn = Boolean(env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_API_KEY)
  const frame = (id: string, response: unknown) =>
    JSON.stringify({
      type: 'control_response',
      response: { subtype: 'success', request_id: id, response }
    })
  return [
    frame('orca-model-discovery', { models: [{ value: 'sonnet', displayName: 'Sonnet' }] }),
    frame('orca-model-settings', { applied: {}, effective: { env: {} } }),
    frame('orca-signin-discovery', {
      account: {
        tokenSource: signedIn ? 'CLAUDE_CODE_OAUTH_TOKEN' : 'none',
        apiProvider: 'firstParty'
      }
    })
  ].join('\n')
}

describe.skipIf(process.platform === 'win32')('token account sign-in and usage', () => {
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
    installClaudeProfileRouter(undefined)
    setMainHttpClient(null)
    for (const dir of roots.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function signInCheck(root: string, accountId: string, seen: string[] = []) {
    const home = join(root, 'data', 'claude-profiles', accountId, 'home')
    const probe = createClaudeModelCatalogProbe({
      resolveCommand: () => ({ command: process.execPath, prefixArgs: [] }),
      resolveInheritedEnv: async () => ({ PATH: process.env.PATH ?? '' }),
      resolveAuthPolicy: () => ({ account: 'managed' }),
      runListing: (async (_launch: unknown, options: { inheritedEnv: Record<string, string> }) => {
        seen.push(options.inheritedEnv.CLAUDE_CODE_OAUTH_TOKEN ?? '')
        return cliReply(options.inheritedEnv)
      }) as never
    })
    return probe(agentSessionAccountHome({ accountHomeVariable: 'CLAUDE_CONFIG_DIR' }, home), {
      cwd: root
    })
  }

  it('does not report a token account signed out when its command answered', async () => {
    const root = tmp()
    const router = routerFor(
      root,
      [account('a1', { kind: 'oauth-token', command: stubCommand(root, 'print') })],
      'a1'
    )
    const home = router.accountHome('a1')
    expect(home).toContain('a1')
    const seen: string[] = []
    const result = await signInCheck(root, 'a1', seen)
    expect(result.unavailable).toBeUndefined()
    expect(seen).toContain(VALUE)
    expect(logs.join('\n')).not.toContain(VALUE)
  })

  it('names the failing command and never the value when the command fails', async () => {
    const root = tmp()
    routerFor(
      root,
      [account('f1', { kind: 'oauth-token', command: stubCommand(root, 'fail') })],
      'f1'
    )
    const error = await signInCheck(root, 'f1').then(
      () => null,
      (reason: Error) => reason
    )
    expect(error?.message).toContain('Account f1')
    expect(error?.message).toContain('the command failed')
    expect(error?.message).not.toContain(VALUE)
  })

  it('says an API key is billed per use instead of unavailable', async () => {
    const root = tmp()
    const router = routerFor(
      root,
      [account('k1', { kind: 'api-key', command: stubCommand(root, 'print') })],
      'k1'
    )
    const result = await fetchActiveClaudeRateLimits({
      authPreparation: claudeAccountUsagePreparation(router, 'k1')
    })
    expect(getProviderUsageStatusLabel(result, (_key, fallback) => fallback)).toBe(
      'API key, billed per use'
    )
  })

  it('reads usage with the token, and says it is not shown when the token cannot', async () => {
    const root = tmp()
    const router = routerFor(
      root,
      [account('t1', { kind: 'oauth-token', command: stubCommand(root, 'print') })],
      't1'
    )
    const requests: { auth: string }[] = []
    let respond: () => Response = () =>
      new Response(JSON.stringify({ five_hour: { utilization: 12, resets_at: null } }), {
        status: 200
      })
    setMainHttpClient({
      fetch: async (_url, init) => {
        requests.push({
          auth: String((init?.headers as Record<string, string> | undefined)?.Authorization)
        })
        return respond()
      },
      proxySession: () => null
    })
    const preparation = claudeAccountUsagePreparation(router, 't1')

    const ok = await fetchActiveClaudeRateLimits({ authPreparation: preparation })
    expect(ok.status).toBe('ok')
    expect(requests[0]?.auth).toBe(`Bearer ${VALUE}`)

    respond = () =>
      new Response(JSON.stringify({ error: { message: 'token lacks scope user:profile' } }), {
        status: 403
      })
    const refused = await fetchActiveClaudeRateLimits({ authPreparation: preparation })
    expect(refused.status).toBe('error')
    expect(getProviderUsageStatusLabel(refused, (_key, fallback) => fallback)).toBe(
      'Usage not shown for token accounts'
    )
    expect(JSON.stringify(refused)).not.toContain(VALUE)

    // BAD-1060: a 429 from a token that cannot read usage is no limit: same plain text, no retry
    // delay, and never the browser sign-in's numbers under the token's name.
    respond = () => new Response('{}', { status: 429, headers: { 'retry-after': '3600' } })
    const throttled = await fetchActiveClaudeRateLimits({ authPreparation: preparation })
    expect(throttled.status).toBe('error')
    expect(throttled.usageMetadata?.failureKind).toBe('token-no-usage')
    expect(throttled.usageMetadata?.retryAtMs).toBeUndefined()
    expect(getProviderUsageStatusLabel(throttled, (_key, fallback) => fallback)).toBe(
      'Usage not shown for token accounts'
    )
    expect(logs.join('\n')).not.toContain(VALUE)
  })
})
