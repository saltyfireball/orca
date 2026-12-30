// BAD-939: adding a token account with --select through the real account service. The add runs in
// the service's mutation queue; selecting must not wait on that same queue, or the add never ends
// and every later add or remove stops behind it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { ClaudeAccountService } from '../../claude-accounts/service'
import { claudeTokenAccountService } from './claude-token-account-host'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'

vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null
}))

const roots: string[] = []
afterEach(() => {
  installClaudeProfileRouter(undefined)
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

function build() {
  const root = mkdtempSync(join(tmpdir(), 'claude-token-service-'))
  roots.push(root)
  let settings: GlobalSettings = getDefaultSettings('/tmp')
  const runtimeAuth = {
    router: {
      accountHome: (id: string) => join(root, id, 'home'),
      userConfigDir: () => join(root, 'personal'),
      systemDefaultHome: () => join(root, 'personal'),
      copiedLoginIntoSystemDefault: () => false,
      copiedLoginIntoSystemDefaultAsync: async () => false,
      coveredBySystemDefault: () => false,
      userHome: join(root, 'user'),
      systemDefaultLoginAsync: async () => null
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
  installClaudeProfileRouter({
    runTokenCommand: async () => ({ ok: true, value: 'stub-value-0123456789' })
  } as unknown as ClaudeProfileRouter)
  const service = new ClaudeAccountService(
    {
      getSettings: () => settings,
      updateSettings: (patch) => {
        settings = { ...settings, ...patch }
      },
      updateSettingsAndFlush: async (patch, options) => {
        settings = { ...settings, ...patch, ...options?.deriveUpdates?.(settings) }
        return settings
      }
    },
    {
      evictInactiveClaudeCache: vi.fn(),
      refreshForClaudeAccountChange: vi.fn(async () => createEmptyRateLimitState())
    },
    runtimeAuth
  )
  return { service, getSettings: () => settings }
}

// Shorter than the default: before the fix the add never ended, so a hang fails fast.
it('adds a token account and selects it, and a later remove still runs', async () => {
  const { service, getSettings } = build()
  const state = await claudeTokenAccountService().addTokenAccount({
    name: 'Account A',
    kind: 'oauth-token',
    command: 'stub',
    select: true
  })
  const added = getSettings().claudeManagedAccounts[0]
  expect(added?.tokenAuth).toEqual({ kind: 'oauth-token', command: 'stub' })
  expect(getSettings().activeClaudeManagedAccountId).toBe(added?.id)
  expect(state.accounts).toHaveLength(1)

  await service.removeAccount(added!.id)
  expect(getSettings().claudeManagedAccounts).toHaveLength(0)
}, 5000)
