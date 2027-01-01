// SLRM-2271 (FORK.md "Device approval"): a new pairing waits until a device that is already
// approved, or the server's owner, approves it. Shared by the gate, the CLI and the Settings card.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { ForkGlobalSettings } from './fork-global-settings'
import { pairingCallerReportParams } from './pairing-caller-report-params'
import type { ForkUnusedDeviceAccess } from './unused-device-access'

/** The error code a waiting device gets; clients treat it as transient and keep their pairing. */
export const FORK_DEVICE_APPROVAL_PENDING_CODE = 'device_approval_pending'

export type ForkDeviceApprovalStatus = 'approved' | 'waiting' | 'unused-link' | 'not-approved'

export type ForkPairedDevice = {
  deviceId: string
  name: string
  scope: 'mobile' | 'runtime'
  status: ForkDeviceApprovalStatus
  /** Shown on the waiting device; only for status "waiting". */
  code?: string
  pairedAt: number
  lastSeenAt: number
  /** The device this one was paired through (a phone through a desktop, a re-keyed install). */
  via?: string
  /** Fork BAD-1150: the owner marked it as theirs; only in this computer's own window's list, and
   *  (BAD-1502) only on a phone paired straight to this computer, the one kind that can be marked. */
  ownerMarked?: boolean
  /** Fork BAD-2374: when it loses its access unused; absent from older hosts and for an unused link. */
  unused?: ForkUnusedDeviceAccess
}

export type ForkDeviceListResult = { enabled: boolean; devices: ForkPairedDevice[] }

export type ForkDeviceActionResult = { deviceId: string; name: string }

/** An approval code (any case, dash optional) or a device id. */
export const ForkDeviceTargetParams = lazyZodSchema(() =>
  z.object({
    target: z.string().trim().min(1).max(200),
    /** BAD-1374, BAD-1393: who asked; an agent's approve, deny or revoke waits for a person. */
    ...pairingCallerReportParams()
  })
)
export type ForkDeviceTargetParams = z.infer<typeof ForkDeviceTargetParams>

/** Fork BAD-2374: keep a device however long it goes unused, or stop keeping it. */
export const ForkDeviceKeepParams = lazyZodSchema(() =>
  z.object({
    target: z.string().trim().min(1).max(200),
    keep: z.boolean(),
    ...pairingCallerReportParams()
  })
)

export function forkDeviceApprovalEnabled(
  settings: Pick<ForkGlobalSettings, 'forkDeviceApproval'> | null | undefined
): boolean {
  return settings?.forkDeviceApproval === true
}

/** Codes compare without case, spaces or dashes. */
export function normalizeForkApprovalCode(value: string): string {
  return value.toUpperCase().replace(/[\s-]/g, '')
}

export const ForkDeviceListParams = lazyZodSchema(() => z.object({}))

/** Fork BAD-1150: mark (or unmark) a paired device as the owner's own, by its device id. */
export const ForkDeviceMarkOwnParams = lazyZodSchema(() =>
  z.object({ deviceId: z.string().trim().min(1).max(200), own: z.boolean() })
)

/** Fork BAD-1733: the relayed phones (by their key in the delegated device sync) the desktop's owner marked there. */
export const ForkDelegatedOwnerMarksParams = lazyZodSchema(() =>
  z
    .object({
      phoneKeys: z.array(z.string().min(1).max(128)).max(32),
      clientInstanceId: z.string().min(1).max(128).optional()
    })
    .strict()
)
export type ForkDelegatedOwnerMarksParams = z.infer<typeof ForkDelegatedOwnerMarksParams>
