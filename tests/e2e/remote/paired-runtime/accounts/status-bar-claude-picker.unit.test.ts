// @vitest-environment happy-dom
// BAD-1704: the status bar's Claude picker lists this computer's accounts, the ones `orca account
// list` prints here, even while a paired server's workspace has focus. The listing is the real
// main-process account service over real account folders (a browser login, two API keys, two
// subscription tokens and a System default login); the picker is the renderer's real owner hook
// and Claude menu. The one stand-in is the focused-workspace lookup, which names the server.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../src/shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../src/shared/settings/global-settings-types'
import type { ClaudeManagedAccount } from '../../../../../src/shared/agent-accounts/managed-account-types'
import type { ProviderRateLimits } from '../../../../../src/shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../src/shared/agent-usage/rate-limits/rate-limit-state-factory'

const SERVER = 'server-one'

vi.mock('../../../../../src/main/macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null
}))
// Why the stand-in: resolving a focused workspace's host needs a whole workspace store; this
// answers what it answers for a workspace on the paired server.
vi.mock('@/runtime/provider-accounts/ownership/use-active-account-owner', () => ({
  useActiveAccountOwner: () => ({
    target: { kind: 'environment', environmentId: SERVER },
    wslHostDistro: null
  })
}))

const { ClaudeAccountService } = await import('../../../../../src/main/claude-accounts/service')
const { claudeStateFile } =
  await import('../../../../../src/main/claude-accounts/sign-in/claude-account-folder')
const { useAppStore } = await import('../../../../../src/renderer/src/store/index')
const { TooltipProvider } = await import('../../../../../src/renderer/src/components/ui/tooltip')
const { ClaudeSwitcherMenu } =
  await import('../../../../../src/renderer/src/components/status-bar/accounts/ClaudeSwitcherMenu')
const { useOwnerUsageRateLimits } =
  await import('../../../../../src/renderer/src/components/status-bar/usage/use-owner-usage-rate-limits')

const roots: string[] = []
afterEach(() => {
  cleanup()
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

function login(dir: string, email: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(claudeStateFile(dir), JSON.stringify({ oauthAccount: { emailAddress: email } }))
}

function saved(id: string, email: string, extra: Partial<ClaudeManagedAccount> = {}) {
  return {
    id,
    email,
    managedAuthPath: '',
    managedAuthRuntime: 'host' as const,
    wslDistro: null,
    authMethod: 'unknown' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    ...extra
  }
}

function reading(percent: number): ProviderRateLimits {
  return {
    provider: 'claude',
    session: { usedPercent: percent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    status: 'ok',
    error: null,
    updatedAt: 1
  }
}

/** This computer: the real account service over a browser login, two keys and two tokens. */
function thisComputer() {
  const root = mkdtempSync(join(tmpdir(), 'status-bar-claude-picker-'))
  roots.push(root)
  login(join(root, 'personal'), 'first-plan@example.test')
  login(join(root, 'browser', 'home'), 'second-plan@example.test')
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    claudeManagedAccounts: [
      saved('browser', 'second-plan@example.test', { authMethod: 'subscription-oauth' }),
      saved('key-a', 'Key A', { tokenAuth: { kind: 'api-key', command: 'stub a' } }),
      saved('key-b', 'Key B', { tokenAuth: { kind: 'api-key', command: 'stub b' } }),
      saved('token-a', 'Token A', { tokenAuth: { kind: 'oauth-token', command: 'stub c' } }),
      saved('token-b', 'Token B', { tokenAuth: { kind: 'oauth-token', command: 'stub d' } })
    ],
    activeClaudeManagedAccountId: 'browser',
    activeClaudeManagedAccountIdsByRuntime: { host: 'browser', wsl: {} }
  }
  const service = new ClaudeAccountService(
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
      prepareAccountFolder: vi.fn(),
      removeAccountFolder: vi.fn(),
      getRuntimeConfigDir: () => '/unused'
    }
  )
  return { service, settings: () => settings }
}

/** The paired server: one token account of its own, selected there. */
function serverSnapshot() {
  return {
    claude: {
      accounts: [{ ...saved('server-token', 'Server token'), tokenAuth: undefined }],
      activeAccountId: 'server-token',
      activeAccountIdsByRuntime: { host: 'server-token', wsl: {} }
    },
    codex: {
      accounts: [],
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: {} }
    },
    rateLimits: createEmptyRateLimitState({ claude: reading(64) })
  }
}

function StatusBarClaudePicker() {
  const ownerUsage = useOwnerUsageRateLimits(useAppStore((s) => s.rateLimits))
  return createElement(ClaudeSwitcherMenu, {
    claude: ownerUsage.rateLimits.claude,
    ownerUsage
  })
}

let local: ReturnType<typeof thisComputer>
beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  local = thisComputer()
  Object.assign(window, {
    api: {
      app: { getLocalHostname: async () => 'desk-one.local' },
      claudeAccounts: { list: async () => local.service.listAccounts() },
      codexAccounts: { list: async () => serverSnapshot().codex },
      rateLimits: { refreshOnOwnerReturn: async () => {} },
      runtimeEnvironments: {
        subscribe: async (
          _args: unknown,
          handlers: { onResponse?: (response: unknown) => void }
        ) => {
          queueMicrotask(() =>
            handlers.onResponse?.({
              id: 'server',
              _meta: { runtimeId: 'server' },
              ok: true,
              result: { type: 'snapshot', snapshot: serverSnapshot() }
            })
          )
          return { sendBinary: () => {}, unsubscribe: () => {} }
        }
      }
    }
  })
  useAppStore.setState({
    settings: local.settings(),
    runtimeEnvironments: [{ id: SERVER, name: 'Server One' }] as never,
    fetchSettings: vi.fn(async () => {}),
    fetchInactiveClaudeAccountUsage: vi.fn(async () => {}),
    recordFeatureInteraction: vi.fn(),
    refreshClaudeRateLimitsForTarget: vi.fn(async () => {}),
    usagePercentageDisplay: 'used',
    rateLimits: createEmptyRateLimitState({ claude: reading(23) })
  })
})

it("lists this computer's accounts with the CLI's tick while a server's workspace has focus", async () => {
  const listed = local.service.listAccounts()
  render(createElement(TooltipProvider, null, createElement(StatusBarClaudePicker)))
  fireEvent.pointerDown(screen.getByRole('button', { name: /Open Claude details/ }), {
    button: 0,
    ctrlKey: false
  })

  expect(await screen.findByText('Accounts on desk-one')).toBeDefined()
  // Every account `orca account list` prints here; the server is only its Servers row.
  for (const account of listed.accounts) {
    expect(await screen.findByRole('menuitem', { name: new RegExp(account.email) })).toBeDefined()
  }
  expect(screen.queryByRole('menuitem', { name: /^Server token/ })).toBeNull()

  // The tick is the account the CLI calls active, and the browser login reads this computer's usage.
  const active = screen.getByRole('menuitem', { name: /second-plan@example\.test/ })
  expect(listed.activeAccountId).toBe('browser')
  // Upstream v1.4.329 lets the keyboard reach the current account, to read its limits.
  expect(active.getAttribute('aria-current')).toBe('true')
  expect(active.getAttribute('aria-disabled')).toBeNull()
  expect(within(active).getByText('23% used')).toBeDefined()
  expect(within(active).queryByText('64% used')).toBeNull()

  // The CLI login row names the login it stands for.
  expect(listed.systemDefaultEmail).toBe('first-plan@example.test')
  const systemDefault = screen.getByRole('menuitem', { name: /Claude CLI login/ })
  expect(within(systemDefault).getByText('first-plan@example.test')).toBeDefined()
})
