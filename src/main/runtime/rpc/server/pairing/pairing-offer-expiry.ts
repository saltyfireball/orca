import {
  isExpiredPairingOffer,
  isPendingTokenRow,
  mobilePairingConnectionModeOf,
  sameGrants,
  type DeviceEntry
} from './device-entry'
import type { MobilePairingConnectionMode } from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { RuntimePairingReach } from '../../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import type { DeviceScope } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeDeviceGrant } from '../../callers/rpc-method-permission'

// Desktop UI offers; a printed one has its own time (fork BAD-2208) or, with none, no TTL.
export const MOBILE_PAIRING_OFFER_TTL_MS = 10 * 60_000
export const RUNTIME_PAIRING_OFFER_TTL_MS = 60 * 60_000
// A phone mid-scan keeps the old offer while re-advertisement mints a fresh one.
export const PAIRING_OFFER_REUSE_MARGIN_MS = 60_000

// Fork (BAD-2208): an offer that `orca serve` or `orca pair` printed, which outlives the desktop's.
function isPrintedOfferLife(ttlMs: number | undefined): boolean {
  return ttlMs === undefined || ttlMs > RUNTIME_PAIRING_OFFER_TTL_MS
}

function offerLifeMs(device: DeviceEntry): number | undefined {
  return device.offerExpiresAt === undefined ? undefined : device.offerExpiresAt - device.pairedAt
}

// A long offer is shown again only in its first half, so a link printed now lasts.
function reuseMarginMs(ttlMs: number): number {
  return isPrintedOfferLife(ttlMs) ? ttlMs / 2 : PAIRING_OFFER_REUSE_MARGIN_MS
}

/** Unscanned offers, excluding rows that authenticated this session but failed to persist it. */
export function pendingPairingOffers(
  devices: readonly DeviceEntry[],
  scope: DeviceScope,
  seen: ReadonlySet<string>
): DeviceEntry[] {
  return devices.filter((d) => isPendingTokenRow(d) && d.scope === scope && !seen.has(d.deviceId))
}

/** Only an offer made for the same time is reused, so a printed link never ends with the desktop's. */
export function reusablePairingOffer<T extends DeviceEntry>(
  offers: readonly T[],
  grants: readonly RuntimeDeviceGrant[],
  offerTtlMs: number | undefined,
  createdByDeviceId?: string,
  now = Date.now()
): T | null {
  return (
    offers.find(
      (d) =>
        d.createdByDeviceId === createdByDeviceId &&
        sameGrants(d, grants) &&
        (offerTtlMs === undefined
          ? d.offerExpiresAt === undefined
          : d.offerExpiresAt !== undefined &&
            offerLifeMs(d) === offerTtlMs &&
            d.offerExpiresAt - now > reuseMarginMs(offerTtlMs))
    ) ?? null
  )
}

/** Expired never-seen offers safe to drop: not seen this session and not anyone's parent. */
export function expiredPairingOffers(
  devices: readonly DeviceEntry[],
  seen: ReadonlySet<string>,
  now = Date.now()
): DeviceEntry[] {
  const parents = new Set(devices.flatMap((d) => [d.parentDeviceId, d.forkedFrom]))
  return devices.filter(
    (d) => isExpiredPairingOffer(d, now) && !seen.has(d.deviceId) && !parents.has(d.deviceId)
  )
}

export function withoutExpiredUnboundOffers(
  devices: DeviceEntry[],
  seen: ReadonlySet<string>
): DeviceEntry[] {
  const unbound = new Set(expiredPairingOffers(devices, seen).filter((d) => !d.relayBinding))
  return unbound.size === 0 ? devices : devices.filter((d) => !unbound.has(d))
}

/** Pre-restart hash-only unbound offers matching a re-advertisement that can no longer be re-shown. */
export function withoutStaleUnreusableUnboundOffers(
  devices: DeviceEntry[],
  scope: DeviceScope,
  seen: ReadonlySet<string>,
  grants: readonly RuntimeDeviceGrant[],
  offerTtlMs: number | undefined,
  createdByDeviceId: string | undefined,
  hasSessionToken: (device: DeviceEntry) => boolean
): DeviceEntry[] {
  const stale = new Set(
    pendingPairingOffers(devices, scope, seen).filter(
      (d) =>
        !d.relayBinding &&
        !hasSessionToken(d) &&
        d.createdByDeviceId === createdByDeviceId &&
        sameGrants(d, grants) &&
        isPrintedOfferLife(offerLifeMs(d)) === isPrintedOfferLife(offerTtlMs)
    )
  )
  return stale.size === 0 ? devices : devices.filter((d) => !stale.has(d))
}

/** Rotate on a mode or issuer reach change, or when a pending Relay offer cannot be reused. */
export function hasPendingMobileOfferRequiringRotation(
  offers: readonly DeviceEntry[],
  policy: {
    connectionMode: MobilePairingConnectionMode
    hasReusablePending: boolean
    reach: RuntimePairingReach
    createdByDeviceId?: string
  }
): boolean {
  return offers.some(
    (offer) =>
      mobilePairingConnectionModeOf(offer) !== policy.connectionMode ||
      (!policy.hasReusablePending && offer.relayBinding !== undefined) ||
      // The owner's list includes delegated offers. Only compare reach for the same issuer.
      (offer.createdByDeviceId === policy.createdByDeviceId &&
        (offer.pairingReach ?? 'network') !== policy.reach)
  )
}
