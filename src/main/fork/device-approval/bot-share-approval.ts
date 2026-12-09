// BAD-1619 (FORK.md "Teammates' share devices from outside wait too"): Device approval's side of a
// held share row: listed waiting with its code, approved into the record, or denied off the store.
import type {
  BotShareDevice,
  BotShareDeviceStore
} from '../../runtime/rpc/server/pairing/bot-share-device-store'
import type { Bot } from '../../../shared/bot-types'
import { botShareGivenName } from '../../../shared/bots/bot-home-of'
import type { ForkDeviceActionResult, ForkPairedDevice } from '../../../shared/fork/device-approval'
import type { DeviceApprovalStore } from './device-approval-store'
import { notifyForkDeviceFileEdit } from '../pairing-person/pairing-person-gate'
import {
  forkApproveBotShareRow,
  forkBotShareRowHeld,
  forkBotShareRowName,
  setForkBotShareRowsNotice
} from './bot-share-rows-record'

export type BotShareBots = { list(): readonly Pick<Bot, 'id' | 'name' | 'shares'>[] }

/** A held row is named by its teammate, its kind of device and its bot, in the list and the notice. */
export function attachForkBotShareRowNotice(bots: BotShareBots | undefined): void {
  const name = (row: BotShareDevice): string => {
    const bot = bots?.list().find((entry) => entry.id === row.botId)
    const device = row.scope === 'mobile' ? 'phone' : 'computer'
    const person = botShareGivenName(bot ?? {}, row.accountId)
    return `${person}'s ${device} on the shared bot ${bot?.name ?? row.botId}`
  }
  setForkBotShareRowsNotice(
    (rows) => notifyForkDeviceFileEdit('appeared', rows.map(name), 'bot-share'),
    name
  )
}

/** Share rows written from outside the app, each waiting with its code. */
export function forkHeldShareRows(
  approvals: DeviceApprovalStore,
  shares: BotShareDeviceStore | null
): ForkPairedDevice[] {
  if (!shares) {
    return []
  }
  return shares
    .list()
    .filter((row) => forkBotShareRowHeld(shares, row.deviceId))
    .map((row) => ({
      deviceId: row.deviceId,
      name: forkBotShareRowName(row),
      scope: row.scope,
      status: 'waiting' as const,
      code: (
        approvals.pendingFor(row.deviceId) ?? approvals.recordAttempt(row.deviceId, Date.now())
      ).code,
      pairedAt: row.pairedAt,
      lastSeenAt: 0,
      ...(row.parentDeviceId ? { via: row.parentDeviceId } : {})
    }))
}

type HeldShare = { shares: BotShareDeviceStore; row: BotShareDevice }

/** The held share row a waiting code or a device id names, if any. */
export function forkHeldShareTarget(
  approvals: DeviceApprovalStore,
  shares: BotShareDeviceStore | null | undefined,
  target: string
): HeldShare | null {
  const row = shares?.get(approvals.findPendingByCode(target) ?? target)
  return shares && row && forkBotShareRowHeld(shares, row.deviceId) ? { shares, row } : null
}

/** A person's yes: the row is the app's own from now on and signs in; answers once its record is
 *  on disk (BAD-1652), so a restart does not hold it again. */
export async function forkApproveHeldShare(
  approvals: DeviceApprovalStore,
  held: HeldShare
): Promise<ForkDeviceActionResult> {
  if (!(await forkApproveBotShareRow(held.shares, held.row))) {
    throw new Error(
      `${forkBotShareRowName(held.row)} is approved until this app restarts, but the approval could not be saved; approve it again.`
    )
  }
  // Only its waiting code goes; the row itself is approved by the line above.
  void approvals.forget(held.row.deviceId)
  return { deviceId: held.row.deviceId, name: forkBotShareRowName(held.row) }
}

/** A person's no: the row and any phone provisioned under it go; the teammate's share stays. */
export async function forkDenyHeldShare(
  approvals: DeviceApprovalStore,
  held: HeldShare
): Promise<ForkDeviceActionResult> {
  for (const row of held.shares.withChildren([held.row])) {
    await held.shares.remove(row.deviceId)
    await approvals.forget(row.deviceId)
  }
  return { deviceId: held.row.deviceId, name: forkBotShareRowName(held.row) }
}
