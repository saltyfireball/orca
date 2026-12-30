// BAD-940: adding a token account with --select, through the real account service. The select ran
// through the same mutation queue the add holds, so the add never returned and every later select
// and remove waited behind it for good.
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

vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null
}))

const roots: string[] = []
afterEach(() => {
  installClaudeProfileRouter(undefined)
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

function withinMs<T>(work: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms)
    )
  ])
}

it('adds and selects a token account, and later selects and removes still answer', async () => {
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
    runTokenCommand: async () => ({ ok: true, value: 'stub-value' })
  } as never)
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

  const added = await withinMs(
    claudeTokenAccountService().addTokenAccount({
      name: 'Token A',
      kind: 'oauth-token',
      command: 'stub',
      select: true
    }),
    2000
  )
  const id = added.accounts[0]!.id
  expect(added.activeAccountId).toBe(id)

  await withinMs(service.selectAccount(null), 2000)
  expect(settings.activeClaudeManagedAccountId).toBeNull()
  await withinMs(service.removeAccount(id), 2000)
  expect(settings.claudeManagedAccounts).toHaveLength(0)
})
