// SLRM-2271 (FORK.md "Device approval"): the gate every paired device's request passes, and the
// list, approve, deny and revoke actions behind `orca devices` and the Settings card.
import {
  isSupersededMobileTokenRow,
  type DeviceEntry
} from '../../runtime/rpc/server/pairing/device-entry'
import type { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import {
  FORK_DEVICE_APPROVAL_PENDING_CODE,
  forkDeviceApprovalEnabled,
  type ForkDeviceActionResult,
  type ForkDeviceApprovalStatus,
  type ForkDeviceListResult
} from '../../../shared/fork/device-approval'
import { EXCHANGE_PAIRING_TICKET_METHOD } from '../../../shared/remote-runtime/pairing/ticket-exchange-capability'
import { REGISTER_DEVICE_KEY_METHOD } from '../../../shared/remote-runtime/pairing/device-key-capability'
import { RENEW_PHONE_PASS_METHOD } from '../../../shared/phone-pass-contract'
import { DeviceApprovalStore } from './device-approval-store'
import { heldWithoutKeyReason } from './rows-record-key-shared-folder'
import {
  attachForkOwnerDeviceMarks,
  forgetForkOwnerDevice,
  forkOwnerMarkable
} from './owner-device-marks'
import {
  forkApproveDeviceRows,
  forkDeviceRowHeld,
  forkDeviceRowsKeyProblem,
  forkDeviceRowsRecorded,
  setForkDeviceFileNotice
} from './device-rows-record'
import { forkDeviceFileNotice, type NoticeRuntime } from '../pairing-person/pairing-person-gate'
import type { BotShareDeviceStore } from '../../runtime/rpc/server/pairing/bot-share-device-store'
import {
  attachForkBotShareRowNotice,
  forkApproveHeldShare,
  forkDenyHeldShare,
  forkHeldShareRows,
  forkHeldShareTarget,
  type BotShareBots
} from './bot-share-approval'
import { errorResponse } from '../../runtime/rpc/responses/rpc-response'
import { ownerTokenStoreFor } from '../owner-token/owner-token-store'
import { UnusedDevices, type UnusedDevicesServer } from '../unused-devices/unused-devices'
import { UNUSED_DEVICE_DAYS, type ForkUnusedDeviceAccess } from '#shared/fork/unused-device-access'

export type DeviceApprovalServer = UnusedDevicesServer & {
  // BAD-1619: teammates' devices on a shared bot; a row written there from outside waits here too.
  getBotShareDevices?(): BotShareDeviceStore | null
  revokeMobileDevice(deviceId: string): Promise<{ revoked: boolean }>
  revokeRuntimeAccess(deviceId: string): boolean
}

type ApprovalHost = {
  server: DeviceApprovalServer
  store: DeviceApprovalStore
  unused: UnusedDevices
  enabled: () => boolean
}

// What a waiting device may still do: finish its own pairing and see that the host is there.
const WAITING_DEVICE_METHODS: ReadonlySet<string> = new Set([
  'status.get',
  'runtime.clientCapabilities.update',
  EXCHANGE_PAIRING_TICKET_METHOD,
  REGISTER_DEVICE_KEY_METHOD,
  // BAD-2070: a failed report of a new phone, which emails its owner, goes again on a renewal.
  RENEW_PHONE_PASS_METHOD
])

const hosts = new WeakMap<WeakKey, ApprovalHost>()
let activeHost: ApprovalHost | null = null

/** One hook in the RPC server's constructor; the last server made answers `orca devices`. */
export function attachForkDeviceApproval(
  server: DeviceApprovalServer,
  options: {
    userDataPath: string
    runtime: NoticeRuntime & { parts: { bots?: { records: BotShareBots } } }
  }
): void {
  // Why: until settings can be read, assume approval is on, so an unknown device is never let in.
  let lastKnown = true
  const host: ApprovalHost = {
    server,
    store: new DeviceApprovalStore(options.userDataPath),
    unused: new UnusedDevices(server, options.runtime, options.userDataPath), // BAD-2374
    enabled: () => {
      try {
        lastKnown = forkDeviceApprovalEnabled(
          options.runtime.parts.host.requireStore().getSettings() as {
            forkDeviceApproval?: boolean
          }
        )
      } catch {
        // No settings store yet: keep the last answer.
      }
      return lastKnown
    }
  }
  hosts.set(server, host)
  // The request path holds the runtime, not the server.
  hosts.set(options.runtime, host)
  activeHost = host
  host.unused.start()
  const notice = forkDeviceFileNotice(options.runtime)
  setForkDeviceFileNotice(notice) // BAD-1579
  attachForkBotShareRowNotice(options.runtime.parts.bots?.records, notice) // BAD-1619
  // Fork BAD-1150: the owner's own devices, beside approval (FORK.md "Owner's own devices").
  attachForkOwnerDeviceMarks(server, options.userDataPath)
  // BAD-1729: the owner token file from before its key is signed at the first start, not later.
  void ownerTokenStoreFor(options.userDataPath).adopt()
}

/** The device, then whatever it was paired through, up to the row its pairing started from. */
function lineage(registry: DeviceRegistry, device: DeviceEntry): DeviceEntry[] {
  const chain = [device]
  const seen = new Set([device.deviceId])
  let current = device
  for (;;) {
    const nextId = current.forkedFrom ?? current.parentDeviceId
    const next = nextId && !seen.has(nextId) ? registry.getDevice(nextId) : null
    if (!next) {
      return chain
    }
    chain.push(next)
    seen.add(next.deviceId)
    current = next
  }
}

function prepare(host: ApprovalHost): DeviceRegistry | null {
  const registry = host.server.getDeviceRegistry()
  if (registry) {
    host.store.baselineOnce(() =>
      registry
        .listDevices()
        .filter((row) => row.lastSeenAt > 0 && !row.ephemeral)
        .map((row) => row.deviceId)
    )
  }
  return registry
}

/** BAD-1579: the row in the chain written into orca-devices.json from outside the app, if any. */
function heldRow(registry: DeviceRegistry, chain: readonly DeviceEntry[]): DeviceEntry | undefined {
  return chain.find((row) => forkDeviceRowHeld(registry, row.deviceId))
}

/** A held row's waiting code, made the first time anyone looks, so the list and deny can name it. */
function heldPending(host: ApprovalHost, held: DeviceEntry) {
  return host.store.pendingFor(held.deviceId) ?? host.store.recordAttempt(held.deviceId, Date.now())
}

const UNUSED = `This device was not used for ${UNUSED_DEVICE_DAYS} days, so its access ended.`
const OUTSIDE =
  'This device was added to the device file from outside the app, so it waits for approval.'

function waitingMessage(code: string, why = 'This device is waiting for approval.'): string {
  return `${why} Its approval code is ${code}. On the server run "orca devices approve ${code}", or approve it in Settings > Blackfish > Device approval on a device that is already approved.`
}

// BAD-2160: no person can approve a device here, so the words name the way out.
const NOT_ATTACHED =
  'Device approval is not running on this computer, so no paired device is let in. Install another version of the app there.'
let saidNotAttached = false

/** BAD-2160: whether requests on this runtime reach device approval, and whether its device file rows
 *  are recorded; a server with no device registry has no rows to record. */
export function forkDeviceApprovalAttachment(runtime: WeakKey): { host: boolean; rows: boolean } {
  const host = hosts.get(runtime)
  const registry = host?.server.getDeviceRegistry()
  return { host: host !== undefined, rows: !registry || forkDeviceRowsRecorded(registry) }
}

/** Null lets the request through; a string is the refusal a waiting device is shown. */
export function forkDeviceApprovalWait(
  server: WeakKey,
  device: DeviceEntry,
  method: string,
  // BAD-2374: the connection says it is a server's.
  fromServer = false
): string | null {
  const host = hosts.get(server)
  if (!host) {
    // BAD-2160: an upstream merge moved what holds the check; letting everyone in would hide it.
    if (!saidNotAttached) {
      saidNotAttached = true
      console.error(
        '[device approval] not attached to this runtime: every paired device is refused'
      )
    }
    return WAITING_DEVICE_METHODS.has(method) ? null : NOT_ATTACHED
  }
  const registry = prepare(host)
  if (!registry) {
    return null
  }
  const chain = lineage(registry, device)
  // BAD-1579: held whatever the setting and whatever it claims to descend from.
  const held = heldRow(registry, chain)
  if (held) {
    const pending = host.store.recordAttempt(held.deviceId, Date.now())
    // BAD-1752: a run that cannot read the rows key holds every row; say so, not "outside".
    const why = heldWithoutKeyReason(forkDeviceRowsKeyProblem(registry)) ?? OUTSIDE
    return WAITING_DEVICE_METHODS.has(method) ? null : waitingMessage(pending.code, why)
  }
  const ended = host.unused.endedRow(registry, device)
  if (ended) {
    const { code } = host.store.recordAttempt(ended.deviceId, Date.now())
    return WAITING_DEVICE_METHODS.has(method) ? null : waitingMessage(code, UNUSED)
  }
  if (chain.some((row) => host.store.isTrusted(row.deviceId))) {
    host.unused.used(chain, Date.now(), fromServer)
    return null
  }
  const root = chain.at(-1) ?? device
  if (!host.enabled()) {
    host.unused.used(chain, Date.now(), fromServer)
    // Why: a device that signed in while approval was off was let in; turning it on keeps it.
    void host.store.trust(root.deviceId)
    return null
  }
  const pending = host.store.recordAttempt(root.deviceId, Date.now())
  return WAITING_DEVICE_METHODS.has(method) ? null : waitingMessage(pending.code)
}

/** The reply a waiting device is sent for its request, or null to let the request through. */
export function forkDeviceApprovalRefusal(
  server: WeakKey,
  device: DeviceEntry,
  request: { id: string; method: string },
  runtimeId: string,
  fromServer = false
): string | null {
  const wait = forkDeviceApprovalWait(server, device, request.method, fromServer)
  return wait
    ? JSON.stringify(
        errorResponse(request.id, { runtimeId }, FORK_DEVICE_APPROVAL_PENDING_CODE, wait)
      )
    : null
}

function requireHost(): { host: ApprovalHost; registry: DeviceRegistry } {
  const host = activeHost
  const registry = host && prepare(host)
  if (!host || !registry) {
    throw new Error('This host does not accept paired devices, so it has none to approve.')
  }
  return { host, registry }
}

function statusOf(
  host: ApprovalHost,
  registry: DeviceRegistry,
  row: DeviceEntry
): { status: ForkDeviceApprovalStatus; code?: string } {
  const chain = lineage(registry, row)
  // BAD-2374: an ended device reads as waiting, which every paired computer can already show.
  const held = heldRow(registry, chain) ?? host.unused.endedRow(registry, row)
  if (held) {
    return { status: 'waiting', code: heldPending(host, held).code }
  }
  if (chain.some((entry) => host.store.isTrusted(entry.deviceId))) {
    return { status: 'approved' }
  }
  const pending = host.store.pendingFor((chain.at(-1) ?? row).deviceId)
  if (pending) {
    return { status: 'waiting', code: pending.code }
  }
  return { status: row.lastSeenAt === 0 ? 'unused-link' : 'not-approved' }
}

/** `marked`: the owner's own devices, given only when this computer's own window asks (BAD-1150). */
export function listForkPairedDevices(marked?: ReadonlySet<string>): ForkDeviceListResult {
  const { host, registry } = requireHost()
  const shares = host.server.getBotShareDevices?.() ?? null
  host.store.prunePending((id) => registry.getDevice(id) !== null || shares?.get(id) != null)
  host.unused.sweep()
  const all = registry.listDevices()
  // BAD-1502: a phone that moved to a device key is one row, its key's; the token row it left stays hidden.
  const rows = all.filter((row) => !row.ephemeral && !isSupersededMobileTokenRow(row, all))
  const devices = rows.map((row) => {
    const { status, code } = statusOf(host, registry, row)
    const via = row.forkedFrom ?? row.parentDeviceId
    const unused = host.unused.accessOf(registry, row)
    return {
      deviceId: row.deviceId,
      name: row.name,
      scope: row.scope,
      status,
      ...(code ? { code } : {}),
      pairedAt: row.pairedAt,
      lastSeenAt: row.lastSeenAt,
      ...(via ? { via } : {}),
      ...(unused ? { unused } : {}),
      // BAD-1502: only a row that can be marked carries it, so the window offers the button there alone.
      ...(marked && forkOwnerMarkable(row, (id) => registry.getDevice(id))
        ? { ownerMarked: marked.has(row.deviceId) }
        : {})
    }
  })
  return {
    enabled: host.enabled(),
    devices: [...devices, ...forkHeldShareRows(host.store, shares)]
  }
}

/** A code picks the waiting device; otherwise a full device id or a unique prefix of 6+ chars. */
function resolveTarget(host: ApprovalHost, registry: DeviceRegistry, target: string): DeviceEntry {
  const byCode = host.store.findPendingByCode(target)
  const exact = registry.getDevice(byCode ?? target)
  if (exact && !exact.ephemeral) {
    return exact
  }
  const matches =
    target.length >= 6
      ? registry.listDevices().filter((row) => !row.ephemeral && row.deviceId.startsWith(target))
      : []
  if (matches.length === 1) {
    return matches[0]
  }
  throw new Error(
    matches.length > 1
      ? `"${target}" matches more than one device; give more of its id.`
      : `No paired device or waiting code matches "${target}". Run "orca devices list".`
  )
}

function actionResult(row: DeviceEntry): ForkDeviceActionResult {
  return { deviceId: row.deviceId, name: row.name }
}

/** Answers once the approval is on disk (BAD-1652), so a restart never forgets one it reported. */
export async function approveForkDevice(target: string): Promise<ForkDeviceActionResult> {
  const { host, registry } = requireHost()
  const share = forkHeldShareTarget(host.store, host.server.getBotShareDevices?.(), target)
  if (share) {
    return forkApproveHeldShare(host.store, share) // BAD-1619
  }
  const row = resolveTarget(host, registry, target)
  const chain = lineage(registry, row)
  // BAD-1579: a held row (and its chain) becomes the app's own; its waiting code goes.
  const held = heldRow(registry, chain)
  const saves: Promise<boolean>[] = []
  if (held) {
    forkApproveDeviceRows(registry, chain)
    saves.push(host.store.trust(held.deviceId))
  }
  const ended = host.unused.endedRow(registry, row)
  if (ended) {
    saves.push(host.unused.letBackIn(registry, row), host.store.trust(ended.deviceId))
  }
  saves.push(host.store.trust((chain.at(-1) ?? row).deviceId))
  if ((await Promise.all(saves)).includes(false)) {
    throw new Error(
      `${row.name} is approved until this app restarts, but the approval could not be saved; approve it again.`
    )
  }
  return actionResult(row)
}

async function removeRow(host: ApprovalHost, row: DeviceEntry): Promise<void> {
  const removed =
    row.scope === 'mobile'
      ? (await host.server.revokeMobileDevice(row.deviceId)).revoked
      : host.server.revokeRuntimeAccess(row.deviceId)
  if (!removed) {
    throw new Error(`Could not remove ${row.name}; it may already be gone.`)
  }
  await host.store.forget(row.deviceId)
  await forgetForkOwnerDevice(row)
}

/** Refuses a waiting device: its pairing is removed, so it has to pair again. */
export async function denyForkDevice(target: string): Promise<ForkDeviceActionResult> {
  const { host, registry } = requireHost()
  const share = forkHeldShareTarget(host.store, host.server.getBotShareDevices?.(), target)
  if (share) {
    return forkDenyHeldShare(host.store, share) // BAD-1619
  }
  const row = resolveTarget(host, registry, target)
  const chain = lineage(registry, row)
  // BAD-1579: a held row is removed itself, never the approved device it claims to descend from.
  const root =
    heldRow(registry, chain) ?? host.unused.endedRow(registry, row) ?? chain.at(-1) ?? row
  if (!host.store.pendingFor(root.deviceId) && !forkDeviceRowHeld(registry, root.deviceId)) {
    throw new Error(`${row.name} is not waiting for approval. Use "orca devices revoke" instead.`)
  }
  await removeRow(host, root)
  return actionResult(root)
}

/** Removes one paired device (and anything paired through it), approved or not. */
export async function revokeForkDevice(target: string): Promise<ForkDeviceActionResult> {
  const { host, registry } = requireHost()
  const row = resolveTarget(host, registry, target)
  await removeRow(host, row)
  return actionResult(row)
}

/** BAD-2374: keeps a device however long it goes unused, or counts again from now. */
export async function keepForkDevice(
  target: string,
  keep: boolean
): Promise<ForkDeviceActionResult> {
  const { host, registry } = requireHost()
  const row = resolveTarget(host, registry, target)
  if (host.unused.endedRow(registry, row)) {
    throw new Error(`${row.name} lost its access unused. Approve it first to let it back in.`)
  }
  if (!(await host.unused.keep(registry, row, keep))) {
    throw new Error(`Could not save that for ${row.name}; it holds until this app restarts.`)
  }
  return actionResult(row)
}

/** BAD-2374: for the desktop's own lists of links and phones, which do not come from `orca devices`. */
export function forkUnusedDeviceAccess(
  server: WeakKey,
  device: DeviceEntry
): ForkUnusedDeviceAccess | null {
  const host = hosts.get(server)
  const registry = host?.server.getDeviceRegistry()
  return host && registry ? host.unused.accessOf(registry, device) : null
}
