// BAD-2208 (FORK.md): a pairing link that `orca serve` or `orca pair` printed and nobody used stops
// letting anyone in. The real orcad server factory, its readiness link and a real client socket.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pairedRuntimeConnectionFromOffer } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import { sendRemoteRuntimeRequestOnSocket } from '#shared/remote-runtime/requests/remote-runtime-request-socket'
import { probeCliPairingCode } from '../../../cli/runtime/pairing/environment-pairing-exchange'
import { createOrcadRuntimeRpcServer } from '../../orcad/host-runtime/orcad-runtime-rpc'
import { parseArgs } from '../../orcad/serve-startup/orcad-command-arguments'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  createOwnerPairingOffer,
  requestRuntimePairingOffer
} from '../../runtime/rpc/server/pairing/pairing-offer-requests'
import { RUNTIME_PAIRING_OFFER_TTL_MS } from '../../runtime/rpc/server/pairing/pairing-offer-expiry'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { buildServePairingReadiness } from '../../server/serve-pairing-readiness'
import { getServeOptions } from '../../startup/serve-launch/serve-options'
import { normalizeServeModeArgv } from '../../startup/serve-launch/serve-mode-argv'

const HOUR = 60 * 60_000
const START = Date.parse('2026-05-01T12:00:00Z')
const ADDRESS = '127.0.0.1'
let userDataPath: string
let running: OrcaRuntimeRpcServer | null = null

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-pairing-life-'))
})
afterEach(async () => {
  await stop()
  vi.useRealTimers()
  rmSync(userDataPath, { recursive: true, force: true })
})

async function stop(): Promise<void> {
  await running?.stop()
  running = null
}

/** `orcad ...flags`, started again on the same data folder; returns the link it prints. */
async function serve(...flags: string[]): Promise<string> {
  await stop()
  const options = parseArgs(['--port', '0', ...flags])
  running = createOrcadRuntimeRpcServer(new OrcaRuntimeService(), userDataPath, options, ADDRESS)
  await running.start()
  const { pairing } = await buildServePairingReadiness(options, running)
  if (!pairing.available) {
    throw new Error(pairing.guidance)
  }
  return pairing.url
}

async function orcaPair(): Promise<string> {
  const offer = await createOwnerPairingOffer(running!, { scope: 'runtime', address: ADDRESS })
  if (!offer.available) {
    throw new Error(offer.guidance)
  }
  return offer.pairingUrl
}

async function letsIn(url: string): Promise<boolean> {
  const connection = pairedRuntimeConnectionFromOffer(parsePairingCode(url)!)
  return sendRemoteRuntimeRequestOnSocket(connection, 'status.get', { probe: true }, 5_000).then(
    (response) => response.ok,
    () => false
  )
}

/** For a link of an earlier start: each start takes another port, so the registry answers. */
function knows(url: string): boolean {
  return running!.getDeviceRegistry()!.validateToken(parsePairingCode(url)!.deviceToken) !== null
}

describe('a pairing link from a headless server (BAD-2208)', () => {
  it('is refused a day later with how to make a new one', async () => {
    const link = await serve()
    vi.setSystemTime(START + 24 * HOUR)
    expect(await letsIn(link)).toBe(false)
    await expect(probeCliPairingCode(link)).rejects.toThrow(/expired.*orca pair/)
  })

  it('works until then, and the device it paired stays', async () => {
    const link = await serve()
    vi.setSystemTime(START + 23 * HOUR)
    expect(await letsIn(link)).toBe(true)
    vi.setSystemTime(START + 90 * 24 * HOUR)
    expect(await letsIn(link)).toBe(true)
  })

  it('is a good one after a restart, and the one before it is gone', async () => {
    const before = await serve()
    vi.setSystemTime(START + 30 * HOUR)
    const after = await serve()
    expect(await letsIn(after)).toBe(true)
    expect(knows(before)).toBe(false)
  })

  it('lasts as long as --pairing-expiry says, for orca pair too', async () => {
    await serve('--pairing-expiry', '7d')
    const link = await orcaPair()
    vi.setSystemTime(START + 6 * 24 * HOUR)
    expect(await letsIn(link)).toBe(true)
    await serve('--pairing-expiry', '30m')
    const short = await orcaPair()
    vi.setSystemTime(Date.now() + HOUR)
    expect(await letsIn(short)).toBe(false)
  })

  it('never ends with none; a later start without it gives old links a day', async () => {
    await serve('--pairing-expiry', 'none')
    const used = await orcaPair()
    expect(await letsIn(used)).toBe(true)
    const old = await orcaPair()
    vi.setSystemTime(START + 400 * 24 * HOUR)
    // Rows with no end, as the version before wrote them; no link is printed that would retire one.
    await stop()
    running = createOrcadRuntimeRpcServer(
      new OrcaRuntimeService(),
      userDataPath,
      { port: 0, noPairing: true },
      ADDRESS
    )
    await running.start()
    vi.setSystemTime(START + 400 * 24 * HOUR + 25 * HOUR)
    expect(knows(old)).toBe(false)
    expect(knows(used)).toBe(true)
  })

  it('is not a link the desktop shows, nor one about to end', async () => {
    await serve()
    const desktop = await requestRuntimePairingOffer(running!, {
      address: ADDRESS,
      offerTtlMs: RUNTIME_PAIRING_OFFER_TTL_MS
    })
    const first = await orcaPair()
    expect(desktop.available && desktop.pairingUrl).not.toBe(first)
    vi.setSystemTime(START + 11 * HOUR)
    expect(await orcaPair()).toBe(first)
    vi.setSystemTime(START + 13 * HOUR)
    expect(await orcaPair()).not.toBe(first)
  })

  it('takes the flag in every form a server is started with, and refuses a bad time', () => {
    const argv = normalizeServeModeArgv(['orca', 'serve', '--pairing-expiry', '7d'])
    expect(getServeOptions(argv).pairingExpiry).toBe('7d')
    expect(() => parseArgs(['--pairing-expiry', 'soon'])).toThrow(/--pairing-expiry expects/)
    expect(() => parseArgs(['--pairing-expiry'])).toThrow(/--pairing-expiry expects/)
  })
})
