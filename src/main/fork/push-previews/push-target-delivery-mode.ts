// BAD-2032 (FORK.md "Hide notification previews"): a phone whose Hide notification previews switch
// is on gets the host's redacted payload (generic text, an opaque id, no workspace or pane) even
// when the host itself sends full pushes. The host-wide ORCA_MOBILE_PUSH_MODE still wins: redacted
// or disabled there holds for every phone.
import type { MobilePushFilter } from '../../../shared/notifications/mobile-push-contract'
import type { MobilePushDeliveryMode } from '../../runtime/push/mobile-push-delivery-policy'

/** The two payload shapes a send can carry; a dispatcher groups its targets by these. */
export const FORK_PUSH_PAYLOAD_MODES = ['full', 'redacted'] as const satisfies readonly Exclude<
  MobilePushDeliveryMode,
  'disabled'
>[]

/** The payload one phone gets: the host's mode, or redacted when that phone hides previews. */
export function forkTargetPushDeliveryMode(
  hostMode: MobilePushDeliveryMode,
  filter: Pick<MobilePushFilter, 'hidePreviews'>
): MobilePushDeliveryMode {
  return hostMode === 'full' && filter.hidePreviews === true ? 'redacted' : hostMode
}
