// BAD-1150 proof: only this computer's own window marks a paired device as the owner's own; a paired
// desktop, an agent's CLI over a pairing and the local CLI (the owner token's holder and agents) are
// refused. A marked device's typed turn reads owner with the host's name for it; an unmarked one, or
// an agent's CLI on a marked one, reads unknown; removing the pairing drops the mark.
// Real: the RPC dispatcher and method table, device registry on disk, device approval service.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcRequest } from '../../runtime/rpc/core'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import { FORK_DEVICE_APPROVAL_METHODS } from '../../runtime/rpc/methods/fork/fork-device-approval'
import type { AgentJournalTypedBy } from '../../../shared/agent-session/journal/agent-journal-typed-by'
import type { ForkDeviceListResult } from '../../../shared/fork/device-approval'
import { forkCustomAcpTurnMeta } from '../custom-acp-agents/custom-acp-turn-author'
import { attachForkDeviceApproval } from './device-approval-service'
import { OWNER_DEVICES_FILE, resetForkOwnerDeviceMarksForTests } from './owner-device-marks'
import { forkItemMailCommentBy } from '../bot-items/item-comment-by'

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fork-owner-devices-'))
})
afterEach(() => {
  resetForkOwnerDeviceMarksForTests()
  rmSync(dir, { recursive: true, force: true })
})

function setup() {
  const registry = new DeviceRegistry(dir)
  const phone = registry.addDevice('Pocket phone', 'mobile')
  const laptop = registry.addDevice('Spare laptop', 'runtime')
  const server = {
    getDeviceRegistry: () => registry,
    revokeMobileDevice: async (id: string) => registry.removeDevice(id),
    revokeRuntimeAccess: (id: string) => registry.removeDevice(id)
  }
  attachForkDeviceApproval(server, {
    userDataPath: dir,
    runtime: { requireStore: () => ({ getSettings: () => ({}) }) }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these methods read no runtime member; the dispatcher reads its id.
  const runtime = { getRuntimeId: () => 'test-runtime' } as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: [...FORK_DEVICE_APPROVAL_METHODS] })
  const call = (
    method: string,
    params: Record<string, unknown>,
    caller: RpcCallerIdentity,
    callerScope?: RpcCallerScope
  ) => {
    const request: RpcRequest = { id: 'req-1', authToken: 'tok', method, params }
    return dispatcher.dispatch(request, { caller, ...(callerScope ? { callerScope } : {}) })
  }
  const desktop: RpcCallerIdentity = { kind: 'desktop' }
  const mark = (
    deviceId: string,
    own: boolean,
    caller: RpcCallerIdentity = desktop,
    scope?: RpcCallerScope
  ) => call('fork.devices.markOwn', { deviceId, own }, caller, scope)
  const marks = async (caller: RpcCallerIdentity = desktop) => {
    const result = await call('fork.devices.list', {}, caller)
    expect(result).toMatchObject({ ok: true })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fork.devices.list answers with a ForkDeviceListResult.
    const { devices } = (result as { result: ForkDeviceListResult }).result
    return Object.fromEntries(devices.map((device) => [device.name, device.ownerMarked]))
  }
  return { registry, phone, laptop, call, mark, marks }
}

const authorOf = (typedBy: AgentJournalTypedBy) =>
  forkCustomAcpTurnMeta(
    'custom-acp',
    { kind: 'message', role: 'user', blocks: [], typedBy },
    { origin: 'client' }
  )?.orca.author

it('lets only the desktop window mark a device, and a marked device types as the owner', async () => {
  const h = setup()
  const typed = { by: 'device' as const, deviceId: h.phone.deviceId }
  // Default: none marked. BAD-1502: a paired computer, which cannot be marked, carries no mark.
  expect(await h.marks()).toEqual({ 'Pocket phone': false, 'Spare laptop': undefined })
  expect(authorOf(typed)).toEqual({ kind: 'unknown' })

  const paired = { kind: 'paired-device' as const, deviceId: h.laptop.deviceId }
  const pairedScope: RpcCallerScope = { kind: 'runtime-paired', grants: [] }
  for (const [caller, scope] of [
    [paired, pairedScope],
    [{ ...paired, agent: true as const }, pairedScope],
    [{ kind: 'local-cli' as const }, undefined]
  ] as const) {
    const refused = await h.mark(h.phone.deviceId, true, caller, scope)
    expect(refused).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("this computer's own window") }
    })
  }
  // A paired desktop's own list carries no marks.
  expect(await h.marks(paired)).toEqual({ 'Pocket phone': undefined, 'Spare laptop': undefined })
  expect(authorOf(typed)).toEqual({ kind: 'unknown' })

  expect(await h.mark(h.phone.deviceId, true)).toMatchObject({ ok: true })
  expect(await h.marks()).toEqual({ 'Pocket phone': true, 'Spare laptop': undefined })
  expect(authorOf(typed)).toEqual({ kind: 'owner', device: 'Pocket phone' })
  // An agent's CLI over the marked device's pairing is never the owner.
  expect(authorOf({ by: 'agent', deviceId: h.phone.deviceId, own: true })).toEqual({
    kind: 'unknown'
  })
  // A mark covers only its own row: another device stays unknown.
  expect(authorOf({ by: 'device', deviceId: h.laptop.deviceId })).toEqual({ kind: 'unknown' })

  // An item comment written on the marked phone reads as the owner's too; the laptop's does not.
  const comment = (device: string) => [
    { event: { kind: 'commented', actor: { kind: 'owner' as const, device } } }
  ]
  expect(forkItemMailCommentBy(comment(h.phone.deviceId))).toEqual({ forkCommentBy: 'owner' })
  expect(forkItemMailCommentBy(comment(h.laptop.deviceId))).toEqual({ forkCommentBy: 'device' })

  // Unmarking works.
  expect(await h.mark(h.phone.deviceId, false)).toMatchObject({ ok: true })
  expect(forkItemMailCommentBy(comment(h.phone.deviceId))).toEqual({ forkCommentBy: 'device' })
  expect(authorOf(typed)).toEqual({ kind: 'unknown' })
  expect(await h.mark('no-such-device', true)).toMatchObject({ ok: false })
})

it('marks only a phone paired straight to this computer', async () => {
  const h = setup()
  // A paired computer's person/agent split is its own client's claim, so it cannot be marked.
  expect(await h.mark(h.laptop.deviceId, true)).toMatchObject({ ok: false })
  expect(authorOf({ by: 'device', deviceId: h.laptop.deviceId })).toEqual({ kind: 'unknown' })
})

it('drops the mark with the pairing', async () => {
  const h = setup()
  await h.mark(h.phone.deviceId, true)
  const typed = { by: 'device' as const, deviceId: h.phone.deviceId }
  expect(authorOf(typed)).toEqual({ kind: 'owner', device: 'Pocket phone' })
  expect(
    await h.call('fork.devices.revoke', { target: h.phone.deviceId }, { kind: 'desktop' })
  ).toMatchObject({ ok: true })
  expect(authorOf(typed)).toEqual({ kind: 'unknown' })
  const saved = () => JSON.parse(readFileSync(join(dir, OWNER_DEVICES_FILE), 'utf8'))
  expect(saved()).toEqual({ version: 1, devices: [] })

  // A pairing removed another way (Settings' own list, a parent's cascade, a disk edit) reads
  // unmarked at once, and the window's list saves the file without it.
  await h.mark(h.phone.deviceId, true)
  h.registry.removeDevice(h.phone.deviceId)
  expect(authorOf({ by: 'device', deviceId: h.phone.deviceId })).toEqual({ kind: 'unknown' })
  await h.marks()
  expect(saved()).toEqual({ version: 1, devices: [] })
})
