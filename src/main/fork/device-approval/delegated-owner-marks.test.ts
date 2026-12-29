// BAD-1733: a phone that reaches a server through the owner's desktop (its delegated row there) can
// carry the owner mark: set by a person in the server's own window, or by the desktop that relays it,
// which names the phones its owner marked in the desktop's own window. Its turns then read as the
// owner's. An agent's CLI over the desktop's pairing, a desktop of another account, a browser session
// and a phone behind a relayed computer never mark one.
// Real: the RPC dispatcher and method table, the device registry on disk and its delegated rows, the
// owner device marks and the desktop's delegated device sync; only the server's replies are stubbed.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcContext, RpcRequest } from '../../runtime/rpc/core'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import { FORK_DEVICE_APPROVAL_METHODS } from '../../runtime/rpc/methods/fork/fork-device-approval'
import { DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import {
  FORK_DELEGATED_OWNER_MARKS_METHOD,
  FORK_DELEGATED_OWNER_MARKS_RUNTIME_CAPABILITY
} from '../../../shared/fork/delegated-owner-marks-capability'
import { syncDelegatedPhoneGrants } from '../../runtime/mobile-desktop-relay/delegated-phone-grants'
import type {
  MobileDesktopRelayHost,
  MobileDesktopRelayHosts
} from '../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import { acpAuthorOrigin } from '../custom-acp-agents/custom-acp-author-log'
import { attachForkOwnerDeviceMarks, resetForkOwnerDeviceMarksForTests } from './owner-device-marks'
import { resetForkDelegatedOwnerMarksForTests } from './delegated-owner-marks'
import { withFlatParts } from '../flat-runtime.test-fixture'

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fork-delegated-owner-'))
})
afterEach(() => {
  resetForkDelegatedOwnerMarksForTests()
  resetForkOwnerDeviceMarksForTests()
  rmSync(dir, { recursive: true, force: true })
})

/** The paired server: the owner's desktop paired straight to it relays a phone, a computer and that
 *  computer's browser session. */
function server(hostAccount: string | null = null) {
  const registry = new DeviceRegistry(dir)
  const desk = registry.addDevice('Owner laptop', 'runtime')
  const [phone, inner, browser] = registry.upsertDelegatedMobileDevices(desk, [
    { phoneKey: 'phone-1', name: 'Pocket phone via Owner laptop' },
    { phoneKey: 'inner-1', name: 'Inner computer', scope: 'runtime' },
    { phoneKey: 'browser:web-1', name: 'Web via Owner laptop', scope: 'runtime', browser: true }
  ])
  attachForkOwnerDeviceMarks({ getDeviceRegistry: () => registry }, dir)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only these runtime members.
  const runtime = withFlatParts({
    getRuntimeId: () => 'test-runtime',
    getConnectorCloud: () => (hostAccount ? { signedInAccount: () => hostAccount } : null),
    pairedDeviceAccount: () => null
  }) as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: [...FORK_DEVICE_APPROVAL_METHODS] })
  const call = (method: string, params: unknown, context: Partial<RpcContext>) => {
    const request: RpcRequest = { id: 'req-1', authToken: 'tok', method, params }
    return dispatcher.dispatch(request, context)
  }
  const fromDesk = (
    phoneKeys: string[],
    caller: RpcCallerIdentity = { kind: 'paired-device', deviceId: desk.deviceId },
    account = 'usr_owner'
  ) =>
    call(
      FORK_DELEGATED_OWNER_MARKS_METHOD,
      { phoneKeys },
      {
        caller,
        pairedDeviceId: desk.deviceId,
        delegatedMobileDevices: { sync: () => ({ devices: [] }) },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher and the method read only these two members.
        deviceSelf: {
          orcaAccount: () => ({ id: account, name: 'Pat' }),
          clientInstanceId: () => undefined
        } as unknown as RpcContext['deviceSelf']
      }
    )
  const markInWindow = (deviceId: string) =>
    call('fork.devices.markOwn', { deviceId, own: true }, { caller: { kind: 'desktop' } })
  const author = (deviceId: string) => acpAuthorOrigin({ by: 'device', deviceId }).reason
  return { desk, phone, browser, inner, fromDesk, markInWindow, author }
}

it('reads a relayed phone as the owner once the desktop that relays it names it', async () => {
  const s = server()
  expect(s.author(s.phone.deviceId)).toBe('unmarked')
  expect(await s.fromDesk(['phone-1', 'inner-1', 'browser:web-1'])).toMatchObject({
    ok: true,
    result: { marked: 1 }
  })
  expect(s.author(s.phone.deviceId)).toBe('marked')
  expect(s.author(s.inner.deviceId)).toBe('unmarked')
  expect(s.author(s.browser.deviceId)).toBe('unmarked')
  // Not mine on the desktop: its next list leaves the phone out, and the mark goes.
  expect(await s.fromDesk([])).toMatchObject({ ok: true, result: { marked: 0 } })
  expect(s.author(s.phone.deviceId)).toBe('unmarked')
})

it('lets a person in the server’s own window mark a relayed phone, never a relayed computer', async () => {
  const s = server()
  expect(await s.markInWindow(s.phone.deviceId)).toMatchObject({ ok: true })
  expect(s.author(s.phone.deviceId)).toBe('marked')
  for (const row of [s.inner, s.browser, s.desk]) {
    expect(await s.markInWindow(row.deviceId)).toMatchObject({ ok: false })
  }
})

it('refuses an agent’s CLI over the desktop’s pairing', async () => {
  const s = server()
  const agent: RpcCallerIdentity = { kind: 'paired-device', deviceId: s.desk.deviceId, agent: true }
  expect(await s.fromDesk(['phone-1'], agent)).toMatchObject({ ok: false })
  expect(s.author(s.phone.deviceId)).toBe('unmarked')
})

it('refuses a teammate’s desktop, signed in to another account than the host’s', async () => {
  const s = server('usr_owner')
  const caller: RpcCallerIdentity = { kind: 'paired-device', deviceId: s.desk.deviceId }
  expect(await s.fromDesk(['phone-1'], caller, 'usr_mate')).toMatchObject({ ok: false })
  expect(s.author(s.phone.deviceId)).toBe('unmarked')
  expect(await s.fromDesk(['phone-1'], caller, 'usr_owner')).toMatchObject({ ok: true })
  expect(s.author(s.phone.deviceId)).toBe('marked')
})

it('the desktop names the phones its owner marked after each sync, and again on a new mark', async () => {
  // The desktop's own registry: one phone paired straight to it, the other not marked.
  const registry = new DeviceRegistry(dir)
  const mine = registry.addDevice('Pocket phone', 'mobile')
  const other = registry.addDevice('Spare phone', 'mobile')
  attachForkOwnerDeviceMarks({ getDeviceRegistry: () => registry }, dir)
  const sent: unknown[] = []
  const hosts = {
    call: vi.fn(async (_host: unknown, method: string, params: unknown) => {
      if (method === 'status.get') {
        return {
          ok: true,
          result: {
            capabilities: [
              DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY,
              FORK_DELEGATED_OWNER_MARKS_RUNTIME_CAPABILITY
            ]
          }
        }
      }
      if (method === FORK_DELEGATED_OWNER_MARKS_METHOD) {
        sent.push(params)
      }
      return { ok: true, result: { devices: [] } }
    })
  } as unknown as MobileDesktopRelayHosts
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sync reads only the id and fence.
  const host = { environmentId: 'env-1', fence: 'f1' } as MobileDesktopRelayHost
  const phones = [
    { phoneKey: mine.deviceId, name: 'Pocket phone' },
    { phoneKey: other.deviceId, name: 'Spare phone' }
  ]
  const { markForkOwnerDevice } = await import('./owner-device-marks')
  await syncDelegatedPhoneGrants(hosts, host, phones)
  await vi.waitFor(() => expect(sent).toEqual([{ phoneKeys: [] }]))
  await markForkOwnerDevice({ kind: 'desktop' }, mine.deviceId, true)
  await vi.waitFor(() => expect(sent.at(-1)).toEqual({ phoneKeys: [mine.deviceId] }))
})
