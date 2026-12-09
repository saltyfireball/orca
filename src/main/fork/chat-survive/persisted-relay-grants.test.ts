import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withForkRelayGrants } from './relay-grants-wiring'
import { BotToolRelay } from '../../bots/tool-relay/bot-tool-relay'
import { PersistedRelayGrants, RELAY_GRANT_IDLE_MS, relayGrantFile } from './persisted-relay-grants'

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

const dirs: string[] = []
const relays: BotToolRelay[] = []

function fileIn(enabled = () => true): {
  path: string
  grants: () => PersistedRelayGrants
} {
  const dir = mkdtempSync(join(tmpdir(), 'prg-'))
  dirs.push(dir)
  const path = join(dir, 'grants.json')
  return {
    path,
    grants: () => new PersistedRelayGrants(relayGrantFile(() => path, enabled))
  }
}

function relayOn(grants: PersistedRelayGrants): BotToolRelay {
  const relay = withForkRelayGrants(
    new BotToolRelay(
      () => Promise.reject(new Error('no upstream')),
      () => Promise.resolve({ kind: 'unavailable' }),
      () => null
    ),
    grants
  )
  relays.push(relay)
  return relay
}

afterEach(() => {
  for (const relay of relays.splice(0)) {
    relay.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('persisted relay grants (BAD-947)', () => {
  it('a key from an earlier run is recognised again, on the same port, and the file holds no key', async () => {
    const { path, grants } = fileIn()
    const first = relayOn(grants())
    const { origin, token } = await first.grant('bot-1', { bot: '/bots/one' })
    first.close()
    const saved = readFileSync(path, 'utf8')
    expect(saved).not.toContain(token)
    expect(statSync(path).mode & 0o077).toBe(0)
    // The next run: a new relay, a new key for the same bot, the old key still known.
    const second = relayOn(grants())
    const next = await second.grant('bot-1', { bot: '/bots/one' })
    expect(next.token).not.toBe(token)
    expect(next.origin).toBe(origin)
    expect(second.botOf(token)).toBe('bot-1')
    expect(second.botOf(next.token)).toBe('bot-1')
    expect(second.botOf('someone-else')).toBeNull()
  })

  it('an earlier key reaches what the owner latest launch named, and a deleted bot ends all its keys', async () => {
    const { path, grants } = fileIn()
    const first = relayOn(grants())
    const { token } = await first.grant('bot-1', { bot: '/bots/one' })
    await first.grant('bot-2', { bot: '/bots/two' })
    first.close()
    const second = relayOn(grants())
    await second.grant('bot-1', { bot: '/bots/moved' })
    const stored = JSON.parse(readFileSync(path, 'utf8')) as {
      grants: { owner: string; folders: { bot?: string } }[]
    }
    expect(stored.grants.filter((g) => g.owner === 'bot-1').map((g) => g.folders.bot)).toEqual([
      '/bots/moved',
      '/bots/moved'
    ])
    second.revoke('bot-1')
    expect(second.botOf(token)).toBeNull()
    second.close()
    const third = relayOn(grants())
    await third.grant('bot-3', {})
    expect(third.botOf(token)).toBeNull()
  })

  it('a key unused for long stops working, and a damaged file or a taken port costs nothing', async () => {
    const { path, grants } = fileIn()
    const first = relayOn(grants())
    const { token } = await first.grant('bot-1', { bot: '/bots/one' })
    first.close()
    const stored = JSON.parse(readFileSync(path, 'utf8')) as {
      grants: { lastUsed: number }[]
    }
    stored.grants[0]!.lastUsed = Date.now() - RELAY_GRANT_IDLE_MS - 1000
    writeFileSync(path, JSON.stringify(stored))
    const second = relayOn(grants())
    await second.grant('bot-9', {})
    expect(second.botOf(token)).toBeNull()
    second.close()
    writeFileSync(path, '{not json')
    const third = relayOn(grants())
    await expect(third.grant('bot-1', {})).resolves.toMatchObject({
      token: expect.any(String)
    })
  })

  it('a revoked host MCP reach never comes back: not from a launch that began before it, not after a restart (BAD-1384)', async () => {
    const { path, grants } = fileIn()
    const first = relayOn(grants())
    const folders = { bot: '/bots/one', host: '/host/mcp' }
    const early = await first.grant('bot-1', folders)
    const before = first.hostRevocationGeneration('bot-1')
    await first.revokeHostMcp('bot-1')
    expect(first.kept.of(early.token)?.folders.host).toBeUndefined()
    // A launch that sampled its generation before the revocation is refused its host folder.
    await first.grant('bot-1', folders, { hostRevocationGeneration: before })
    expect(first.kept.of(early.token)?.folders.host).toBeUndefined()
    expect(first.kept.of(early.token)?.folders.bot).toBeDefined()
    first.close()
    // A key of an earlier run is stripped too, and the file holds it so across a restart.
    const second = relayOn(grants())
    const older = await second.grant('bot-1', folders)
    second.close()
    const third = relayOn(grants())
    await third.grant('bot-2', {})
    expect(third.kept.of(older.token)?.folders.host).toBeDefined()
    await third.revokeHostMcp('bot-1')
    third.close()
    expect(readFileSync(path, 'utf8')).not.toContain('/host/mcp')
    const fourth = relayOn(grants())
    await fourth.grant('bot-2', {})
    expect(fourth.kept.of(older.token)?.folders.host).toBeUndefined()
    expect(fourth.kept.of(older.token)?.folders.bot).toBeDefined()
  })

  it('keeps nothing while chat survive is off, and removes what an earlier run left', async () => {
    const on = fileIn()
    const first = relayOn(on.grants())
    await first.grant('bot-1', {})
    first.close()
    expect(existsSync(on.path)).toBe(true)
    const off = new PersistedRelayGrants(
      relayGrantFile(
        () => on.path,
        () => false
      )
    )
    const second = relayOn(off)
    const { token } = await second.grant('bot-1', {})
    expect(existsSync(on.path)).toBe(false)
    second.close()
    expect(existsSync(on.path)).toBe(false)
    expect(token).toBeTruthy()
  })

  it('listens elsewhere when the port an earlier run used is taken', async () => {
    const { grants } = fileIn()
    const first = relayOn(grants())
    const { origin } = await first.grant('bot-1', {})
    first.close()
    const port = Number(new URL(origin).port)
    const taken = createServer()
    await new Promise<void>((resolve) => taken.listen(port, '127.0.0.1', resolve))
    try {
      const second = relayOn(grants())
      const next = await second.grant('bot-1', {})
      expect(next.origin).not.toBe(origin)
    } finally {
      taken.close()
    }
  })
})
