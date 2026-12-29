import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

// The test homes have no selected OS account to restore.
vi.mock('../accounts/native-account-launch', () => ({
  restoreSelectedAntigravityAccount: async () => undefined
}))

// By default no key is saved in Orca's store.
const hasSavedKey = vi.hoisted(() => vi.fn(async () => false))
vi.mock('../chat/antigravity-chat-api-key-store', () => ({ hasAntigravityChatApiKey: hasSavedKey }))
const { antigravityAgyOrcaAccount } = await import('./antigravity-agy-orca-home')
const { AcpListingRefused } = await import('../../acp/discovery/acp-listing-account')

const folders: string[] = []
afterEach(() => {
  folders.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }))
})

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), 'agy-orca-home-'))
  folders.push(path)
  return path
}

it.skipIf(process.platform === 'win32')(
  'replaces a destination symlink and never traverses a symlinked config directory outside Orca home',
  async () => {
    const home = folder()
    const user = folder()
    const outside = join(folder(), 'outside.json')
    writeFileSync(outside, '{"outside":true}')
    mkdirSync(join(user, '.gemini', 'config'), { recursive: true })
    const gateway = JSON.stringify({ gateway: { url: 'http://127.0.0.1:3425' } })
    const userConfig = join(user, '.gemini', 'config', 'config.json')
    writeFileSync(userConfig, gateway)
    mkdirSync(join(home, 'config'), { recursive: true })
    const dest = join(home, 'config', 'config.json')
    symlinkSync(outside, dest)

    await antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' }
    )
    expect(lstatSync(dest).isSymbolicLink()).toBe(false)
    expect(readFileSync(dest, 'utf8')).toBe(gateway)
    expect(readFileSync(outside, 'utf8')).toBe('{"outside":true}')

    // A symlinked <orca-home>/config -> ~/.gemini/config must be unlinked, never deleting ~/.gemini/config/config.json.
    rmSync(join(home, 'config'), { recursive: true, force: true })
    symlinkSync(join(user, '.gemini', 'config'), join(home, 'config'), 'junction')
    await antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user, GEMINI_API_KEY: 'k' },
      { method: 'gemini-api-key' }
    )
    expect(existsSync(join(home, 'config'))).toBe(false)
    expect(readFileSync(userConfig, 'utf8')).toBe(gateway)

    // A symlinked <orca-home>/antigravity-acp/cache must not delete acp-auth-state.json outside Orca home.
    const outsideCache = folder()
    const outsideState = join(outsideCache, 'acp-auth-state.json')
    writeFileSync(outsideState, '{"methodId":"gemini-api-key"}')
    symlinkSync(outsideCache, join(home, 'antigravity-acp', 'cache'), 'junction')
    await antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' }
    )
    expect(existsSync(outsideState)).toBe(true)
  }
)

it('fails closed when ~/.gemini/antigravity-cli/settings.json is malformed under oauth-personal', async () => {
  const home = folder()
  const user = folder()
  mkdirSync(join(user, '.gemini', 'antigravity-cli'), { recursive: true })
  writeFileSync(join(user, '.gemini', 'antigravity-cli', 'settings.json'), '{not-json')
  await expect(
    antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' }
    )
  ).rejects.toThrow('could not be read')
  await expect(
    antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user },
      { method: 'oauth-personal' },
      undefined,
      'listing'
    )
  ).rejects.toBeInstanceOf(AcpListingRefused)
  expect(existsSync(join(home, 'antigravity-acp', 'settings.json'))).toBe(false)
})

// BAD-2152: agy reads only the settings.json Orca writes here, so a command the user denied ran.
it("brings the user's deny and ask rules, never their allow rules, to every chat start", async () => {
  const home = folder()
  const user = folder()
  mkdirSync(join(user, '.gemini', 'antigravity-cli'), { recursive: true })
  const source = join(user, '.gemini', 'antigravity-cli', 'settings.json')
  const written = () =>
    JSON.parse(readFileSync(join(home, 'antigravity-acp', 'settings.json'), 'utf8'))
  const start = (method: 'gemini-api-key' | 'oauth-personal') =>
    antigravityAgyOrcaAccount.prepare!(
      { GEMINI_HOME: home, HOME: user, USERPROFILE: user, GEMINI_API_KEY: 'k' },
      { method }
    )
  const own = JSON.stringify({
    model: 'x',
    Permissions: {
      deny: ['command(git push)'],
      ask: ['command(rm)'],
      allow: ['command(curl)']
    }
  })
  writeFileSync(source, own)
  for (const method of ['gemini-api-key', 'oauth-personal'] as const) {
    await start(method)
    expect(written()).toEqual({
      auth: { type: method },
      permissions: { deny: ['command(git push)'], ask: ['command(rm)'] }
    })
  }
  expect(readFileSync(source, 'utf8')).toBe(own)

  writeFileSync(source, '{"permissions":{"deny":["command(npm)"]}}')
  await start('gemini-api-key')
  expect(written().permissions).toEqual({ deny: ['command(npm)'] })

  for (const broken of ['{not-json', '[]', '{"permissions":{"deny":"command(npm)"}}']) {
    writeFileSync(source, broken)
    await expect(start('gemini-api-key'), broken).rejects.toThrow('could not be read')
  }

  rmSync(source)
  await start('gemini-api-key')
  expect(written()).toEqual({ auth: { type: 'gemini-api-key' } })
})
