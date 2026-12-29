// BAD-2209 (FORK.md "The network port closes with the last network device"): whether the runtime's
// port still has to answer on the network.
import {
  isExpiredPairingOffer,
  type DeviceEntry
} from '../../runtime/rpc/server/pairing/device-entry'

// A Relay invite is minted between opening the port and saving the offer; both waits are bounded.
const OFFER_MINT_MS = 60_000
const MAX_TIMER_MS = 2 ** 31 - 1

export type NetworkPortNeed =
  | { kind: 'device' }
  /** Only an unused offer, or one being made, needs it: look again after `waitMs`. */
  | { kind: 'until'; waitMs: number }
  | { kind: 'none' }

export function forkNetworkPortNeed(
  devices: readonly DeviceEntry[],
  exposureAskedAt: number,
  now = Date.now()
): NetworkPortNeed {
  const onNetwork = devices.filter(
    (device) => device.pairingReach === 'network' && !isExpiredPairingOffer(device, now)
  )
  if (onNetwork.some((d) => d.lastSeenAt > 0 || d.offerExpiresAt === undefined)) {
    return { kind: 'device' }
  }
  const until = Math.max(
    exposureAskedAt + OFFER_MINT_MS,
    ...onNetwork.map((device) => device.offerExpiresAt ?? 0)
  )
  return until > now
    ? { kind: 'until', waitMs: Math.min(until - now, MAX_TIMER_MS) }
    : { kind: 'none' }
}
