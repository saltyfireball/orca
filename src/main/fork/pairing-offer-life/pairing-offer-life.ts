// BAD-2208 (FORK.md "A pairing link from a headless server ends"): how long an unused link lasts that
// `orca serve` or `orca pair` prints. The desktop's own links keep their shorter times.
import { DEFAULT_PAIRING_EXPIRY_MS, parsePairingExpiry } from '#shared/fork/pairing-expiry'
import type { DeviceEntry } from '../../runtime/rpc/server/pairing/device-entry'
import { isPendingTokenRow } from '../../runtime/rpc/server/pairing/device-entry'

let printedOfferTtlMs: number | null = DEFAULT_PAIRING_EXPIRY_MS

/** What this server was started with; no flag is the default. */
export function setForkPairingExpiry(flag: string | null | undefined): void {
  const chosen = flag ? parsePairingExpiry(flag) : undefined
  printedOfferTtlMs = chosen === undefined ? DEFAULT_PAIRING_EXPIRY_MS : chosen
}

/** The life of a printed link; undefined when it never ends. */
export function forkPrintedOfferTtlMs(): number | undefined {
  return printedOfferTtlMs ?? undefined
}

/** Links that never ended (made before BAD-2208, or under `none`) get this server's limit from now. */
export function forkWithOfferLimit(devices: DeviceEntry[], now = Date.now()): DeviceEntry[] {
  const ttlMs = forkPrintedOfferTtlMs()
  const endless = (device: DeviceEntry): boolean =>
    isPendingTokenRow(device) &&
    device.offerExpiresAt === undefined &&
    device.parentDeviceId === undefined
  return ttlMs === undefined || !devices.some(endless)
    ? devices
    : devices.map((device) =>
        endless(device) ? { ...device, offerExpiresAt: now + ttlMs } : device
      )
}
