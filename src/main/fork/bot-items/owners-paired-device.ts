// Fork (BAD-1730, FORK.md "Owner steps"): whether a paired device acting on an item is the owner's own,
// so its last tick answers the ask. A device the owner marked as theirs always is. Otherwise its
// account claim is compared with the host's Orca Cloud account, and on a host signed in to none
// (`orca serve`, a build without cloud auth) with the accounts the owner's marked devices claim:
// with neither, the claim is another person's, as upstream reads it.
import {
  forkOwnerDeviceMark,
  forkOwnerMarkedDeviceIdsNow
} from '../device-approval/owner-device-marks'

export function forkPairedDeviceIsOwners(
  deviceId: string,
  claimId: string,
  hostAccountId: string | null,
  accountOfDevice: (deviceId: string) => string | null
): boolean {
  if (forkOwnerDeviceMark(deviceId)) {
    return true
  }
  if (hostAccountId) {
    return claimId === hostAccountId
  }
  return forkOwnerMarkedDeviceIdsNow().some((marked) => accountOfDevice(marked) === claimId)
}
