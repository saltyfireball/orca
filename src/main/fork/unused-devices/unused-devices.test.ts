// BAD-2374 (FORK.md "A device nobody uses loses its access"): a real RPC server, pairing links and client
// sockets; only the date is faked. The list runs the hourly look.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UNUSED_DEVICES_FILE } from '#shared/fork/pairing-files'
import {
  FORK_SERVER_CLIENT_CAPABILITY,
  type ForkUnusedDeviceAccess
} from '#shared/fork/unused-device-access'
import { RemoteRuntimeSharedControlConnection } from '#shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { pairedRuntimeConnectionFromOffer } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { sharedControlEnvironmentPolicy } from '../../runtime/environments/connections/runtime-environment-shared-control-policy'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import {
  approveForkDevice,
  keepForkDevice,
  listForkPairedDevices
} from '../device-approval/device-approval-service'
import { setIdleRecoveryDesktopNotifier } from '../idle-recovery/idle-recovery-notify'
import { forkMarkHeadlessSettingsHost } from '../settings-cli/settings-cli-headless'

const DAY = 24 * 60 * 60_000
const START = Date.parse('2026-05-01T12:00:00Z')
let userDataPath: string
let server: OrcaRuntimeRpcServer | null = null
let notices: string[]

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  notices = []
  setIdleRecoveryDesktopNotifier((title, body) => void notices.push(`${title}: ${body}`))
  userDataPath = mkdtempSync(join(tmpdir(), 'fork-unused-devices-'))
  await start()
})
afterEach(async () => {
  await server?.stop()
  server = null
  setIdleRecoveryDesktopNotifier(null)
  forkMarkHeadlessSettingsHost(false)
  vi.useRealTimers()
  rmSync(userDataPath, { recursive: true, force: true })
})

async function start(): Promise<void> {
  await server?.stop()
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: STATUS_METHODS
  })
  await server.start()
}

function connect(link: string): RemoteRuntimeSharedControlConnection {
  return new RemoteRuntimeSharedControlConnection(
    pairedRuntimeConnectionFromOffer(parsePairingCode(link)!),
    { clientCapabilities: sharedControlEnvironmentPolicy('env-1', 'key-1').clientCapabilities }
  )
}

/** One call over a connection of its own; this server has only the status methods. */
async function callWith(link: string): Promise<string> {
  const client = connect(link)
  try {
    const reply = await client.request('repo.list', {}, 5_000)
    return !reply.ok && reply.error.code === 'method_not_found'
      ? 'let in'
      : reply.ok
        ? 'answered'
        : reply.error.message
  } finally {
    client.close()
    // The host notes a closed socket on its own turn.
    await vi.waitFor(() => expect(server!.readClientActivity().openConnections).toBe(0))
  }
}

async function pair(name: string): Promise<string> {
  const offer = server!.createPairingOffer({
    address: '127.0.0.1',
    scope: 'runtime',
    reach: 'network',
    name
  })
  if (!offer.available) {
    throw new Error('direct pairing unavailable')
  }
  // Without a settings store approval counts as on, so a second device waits first.
  if (/waiting for approval/.test(await callWith(offer.pairingUrl))) {
    await approveForkDevice(listed(name).code!)
    expect(await callWith(offer.pairingUrl)).toBe('let in')
  }
  return offer.pairingUrl
}

function listed(name: string) {
  return listForkPairedDevices().devices.find((device) => device.name === name)!
}
const access = (name: string): ForkUnusedDeviceAccess | undefined => listed(name).unused

/** The day its access ends, from the first day; waits in the test move the clock a little. */
function endsOnDay(name: string): number | null {
  const unused = access(name)
  return unused?.state === 'counting' ? Math.round((unused.endsAt - START) / DAY) : null
}

/** Days on which the host runs and looks. */
function runDays(days: number): void {
  for (let day = 0; day < days; day += 1) {
    vi.setSystemTime(Date.now() + DAY)
    listForkPairedDevices()
  }
}

describe('a device nobody uses (BAD-2374)', () => {
  it('is refused after 90 days, warned of 14 days before, and let back in by the owner', async () => {
    const link = await pair('Old laptop')
    const usedAt = listed('Old laptop').lastSeenAt
    runDays(75)
    expect(notices).toEqual([])
    runDays(1)
    expect(notices).toEqual([expect.stringMatching(/about to lose.*Old laptop.*14 days/)])
    expect(access('Old laptop')).toMatchObject({ warned: true })
    expect(endsOnDay('Old laptop')).toBe(90)
    runDays(15)
    expect(notices).toHaveLength(2)
    expect(await callWith(link)).toMatch(/not used for 90 days/)
    // Knocking is not use.
    expect(access('Old laptop')).toMatchObject({ state: 'ended', lastUsedAt: usedAt })
    await vi.waitFor(() =>
      expect(readFileSync(join(userDataPath, UNUSED_DEVICES_FILE), 'utf8')).toContain('endedAt')
    )
    await start()
    expect(access('Old laptop')).toMatchObject({ state: 'ended' })

    await approveForkDevice(listed('Old laptop').code!)
    expect(listed('Old laptop')).toMatchObject({ status: 'approved', unused: { warned: false } })
  })

  it('works when it was used yesterday, and use moves the date and takes back a warning', async () => {
    const link = await pair('Laptop')
    runDays(89)
    expect(access('Laptop')).toMatchObject({ warned: true })
    expect(await callWith(link)).toBe('let in')
    expect(access('Laptop')).toMatchObject({ warned: false })
    expect(endsOnDay('Laptop')).toBe(179)
    runDays(75)
    expect(await callWith(link)).toBe('let in')
  })

  it('never ends while it is connected, or because the clock jumped or the host was off', async () => {
    const link = await pair('Phone in use')
    const open = connect(link)
    await open.request('status.get', {}, 5_000)
    runDays(120)
    expect(access('Phone in use')).toMatchObject({ state: 'counting', warned: false })
    open.close()
    await vi.waitFor(() => expect(server!.readClientActivity().openConnections).toBe(0))

    const now = Date.now()
    for (const jump of [400, 0, 500, 900]) {
      vi.setSystemTime(now + jump * DAY)
      listForkPairedDevices()
      listForkPairedDevices()
    }
    expect(await callWith(link)).toBe('let in')
    vi.setSystemTime(now + DAY)
    expect(access('Phone in use')).toMatchObject({ warned: false })
    expect(endsOnDay('Phone in use')).toBe(211)
  })

  it('stays when the owner keeps it, or when it is a server', async () => {
    const kept = await pair('Kept tablet')
    await keepForkDevice(listed('Kept tablet').deviceId, true)
    // What orcad sends for a server it is paired with.
    forkMarkHeadlessSettingsHost()
    const serverLink = await pair('Build server')
    forkMarkHeadlessSettingsHost(false)
    runDays(200)
    expect(access('Build server')).toEqual({ state: 'kept', by: 'server' })
    expect(await callWith(kept)).toBe('let in')
    expect(await callWith(serverLink)).toBe('let in')
    expect(notices).toEqual([])
    await keepForkDevice(listed('Build server').deviceId, false)
    runDays(91)
    expect(await callWith(serverLink)).toMatch(/not used for 90 days/)
  })

  it('counts from the update for a device paired long before it', async () => {
    await pair('Desk computer')
    await server!.stop()
    rmSync(join(userDataPath, UNUSED_DEVICES_FILE))
    vi.setSystemTime(START + 300 * DAY)
    await start()
    expect(access('Desk computer')).toMatchObject({ warned: false })
    expect(endsOnDay('Desk computer')).toBe(390)
  })

  it('a desktop does not say it is a server', () => {
    expect(sharedControlEnvironmentPolicy('env-1', 'key-1').clientCapabilities).not.toContain(
      FORK_SERVER_CLIENT_CAPABILITY
    )
  })
})
