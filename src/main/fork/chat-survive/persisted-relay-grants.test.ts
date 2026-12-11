import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withForkRelayGrants } from './relay-grants-wiring'
import { BotToolRelay } from '../../bots/tool-relay/bot-tool-relay'
import {
  PersistedRelayGrants,
  RELAY_GRANT_IDLE_MS,
  relayGrantFile,
  type RelayGrantFile
} from './persisted-relay-grants'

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
  grants: (gate?: (file: RelayGrantFile) => RelayGrantFile) => PersistedRelayGrants
} {
  const dir = mkdtempSync(join(tmpdir(), 'prg-'))
  dirs.push(dir)
  const path = join(dir, 'grants.json')
  return {
    path,
    grants: (gate = (file) => file) =>
      new PersistedRelayGrants(gate(relayGrantFile(() => path, enabled)))
  }
}

const runs = new Map<BotToolRelay, PersistedRelayGrants>()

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
  runs.set(relay, grants)
  return relay
}

/** The app run ends: the relay closes and quit waits for the grants' last write. */
async function quit(relay: BotToolRelay): Promise<void> {
  relay.close()
  await runs.get(relay)!.saved()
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
    await quit(first)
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
    await quit(first)
    const second = relayOn(grants())
    await second.grant('bot-1', { bot: '/bots/moved' })
    await runs.get(second)!.saved()
    const stored = JSON.parse(readFileSync(path, 'utf8')) as {
      grants: { owner: string; folders: { bot?: string } }[]
    }
    expect(stored.grants.filter((g) => g.owner === 'bot-1').map((g) => g.folders.bot)).toEqual([
      '/bots/moved',
      '/bots/moved'
    ])
    second.revoke('bot-1')
    expect(second.botOf(token)).toBeNull()
    await quit(second)
    const third = relayOn(grants())
    await third.grant('bot-3', {})
    expect(third.botOf(token)).toBeNull()
  })

  it('a key unused for long stops working, and a damaged file or a taken port costs nothing', async () => {
    const { path, grants } = fileIn()
    const first = relayOn(grants())
    const { token } = await first.grant('bot-1', { bot: '/bots/one' })
    await quit(first)
    const stored = JSON.parse(readFileSync(path, 'utf8')) as {
      grants: { lastUsed: number }[]
    }
    stored.grants[0]!.lastUsed = Date.now() - RELAY_GRANT_IDLE_MS - 1000
    writeFileSync(path, JSON.stringify(stored))
    const second = relayOn(grants())
    await second.grant('bot-9', {})
    expect(second.botOf(token)).toBeNull()
    await quit(second)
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
    await quit(first)
    // A key of an earlier run is stripped too, and the file holds it so across a restart.
    const second = relayOn(grants())
    const older = await second.grant('bot-1', folders)
    await quit(second)
    const third = relayOn(grants())
    await third.grant('bot-2', {})
    expect(third.kept.of(older.token)?.folders.host).toBeDefined()
    await third.revokeHostMcp('bot-1')
    await quit(third)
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
    await quit(first)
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
    await quit(second)
    expect(existsSync(on.path)).toBe(false)
    expect(token).toBeTruthy()
  })

  it('listens elsewhere when the port an earlier run used is taken', async () => {
    const { grants } = fileIn()
    const first = relayOn(grants())
    const { origin } = await first.grant('bot-1', {})
    await quit(first)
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

  it('a revoke answers once the file dropped the key; one the app never confirmed is not on disk, one before the read still holds (BAD-1647)', async () => {
    const { grants } = fileIn()
    const first = relayOn(grants())
    const { token } = await first.grant('bot-1', { bot: '/bots/one', host: '/host/mcp' })
    const other = await first.grant('bot-2', { bot: '/bots/two' })
    await quit(first)
    // Every write of the next run waits on `release`: the app may die before one lands.
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let waiting = 0
    const gated = (file: RelayGrantFile): RelayGrantFile => ({
      read: () => file.read(),
      write: async (state) => {
        waiting += 1
        await held
        await file.write(state)
      }
    })
    const second = relayOn(grants(gated))
    await second.grant('bot-3', {})
    // As bots.update does: the drop answers once the grants are saved.
    const dropping = second.revokeHostMcp('bot-1').then(() => runs.get(second)!.saved())
    const revoking = second.revoke('bot-2')
    const answered = { host: false, revoke: false }
    void dropping.then(() => (answered.host = true))
    void revoking.then(() => (answered.revoke = true))
    // In this run both take effect at once.
    expect(second.kept.of(token)?.folders.host).toBeUndefined()
    expect(second.botOf(other.token)).toBeNull()
    // The first held write keeps the two behind it queued.
    await vi.waitFor(() => expect(waiting).toBe(1))
    expect(answered).toEqual({ host: false, revoke: false })
    // A crash now: neither was answered, and the file is as it was.
    const crashed = relayOn(grants())
    await crashed.grant('bot-3', {})
    expect(crashed.botOf(other.token)).toBe('bot-2')
    // The run after the crash ends before the held writes land: its own write of the file (still
    // holding bot-2) must not land after them. Two runs never share one file in the app; only
    // this test keeps the crashed run's writes alive to release them later.
    await quit(crashed)
    release()
    await Promise.all([dropping, revoking])
    // Once answered, the next run never brings either back.
    const third = relayOn(grants())
    await third.grant('bot-3', {})
    expect(third.botOf(other.token)).toBeNull()
    expect(third.kept.of(token)?.folders).toEqual({ bot: '/bots/one' })
    await quit(third)
    // A revoke before this run read the file (a bot deleted before its relay listened) holds too.
    const early = relayOn(grants())
    await early.revoke('bot-1')
    const fourth = relayOn(grants())
    await fourth.grant('bot-3', {})
    expect(fourth.botOf(token)).toBeNull()
  })
})
