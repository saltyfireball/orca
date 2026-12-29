import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { DeviceScope } from '../session-graph/runtime-session-contracts'
import { pairingCallerReportParams } from '../../fork/pairing-caller-report-params'

export const PAIRING_LIST_DEVICES_METHOD = 'pairing.listDevices'
export const PAIRING_REVOKE_DEVICE_METHOD = 'pairing.revokeDevice'

export const PairingRevokeDeviceParamsSchema = lazyZodSchema(() =>
  // Fork (BAD-1485): the CLI's caller report, read before an agent's revoke.
  z.object({ deviceId: z.string().min(1).max(256), ...pairingCallerReportParams() }).strict()
)

export type PairingDeviceSummary = {
  deviceId: string
  name: string
  scope: DeviceScope
  pairedAt: number
  lastSeenAt: number | null
  /** Fork (BAD-2208): when an unused link ends; absent for a paired device or a link with no end. */
  offerExpiresAt?: number
  /** A phone signed in to this host's Orca account: revoking it signs it out of Orca too. */
  signedIn?: true
}

export type PairingListDevicesResult = { devices: PairingDeviceSummary[] }
export type PairingRevokeDeviceResult = { status: 'revoked' | 'not_found' | 'cleanup_failed' }
