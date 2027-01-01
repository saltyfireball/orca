// SLRM-2271 (FORK.md "Device approval"): `orca devices` and the Settings card. host-admin, so the
// owner and approved paired desktops can act; a waiting device is refused before it gets here.
import { defineMethod } from '../../core'
import {
  ForkDelegatedOwnerMarksParams,
  ForkDeviceKeepParams,
  ForkDeviceListParams,
  ForkDeviceMarkOwnParams,
  ForkDeviceTargetParams
} from '../../../../../shared/fork/device-approval'
import {
  forkOwnerMarkedDevices,
  markForkOwnerDevice
} from '../../../../fork/device-approval/owner-device-marks'
import {
  approveForkDevice,
  denyForkDevice,
  keepForkDevice,
  listForkPairedDevices,
  revokeForkDevice
} from '../../../../fork/device-approval/device-approval-service'
import {
  forkApproveDevicePerson,
  forkRequireOwnerPerson
} from '../../../../fork/pairing-person/pairing-person-rpc'
import { forkTakeDelegatedOwnerMarks } from '../../../../fork/device-approval/delegated-owner-marks'
import { FORK_DELEGATED_OWNER_MARKS_METHOD } from '../../../../../shared/fork/delegated-owner-marks-capability'

export const FORK_DEVICE_APPROVAL_METHODS = [
  defineMethod({
    name: 'fork.devices.list',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkDeviceListParams,
    handler: async (_params, context) =>
      listForkPairedDevices(
        context.caller?.kind === 'desktop' ? await forkOwnerMarkedDevices() : undefined
      )
  }),
  // BAD-1150: the owner's own devices; refused to every caller but this computer's own window.
  defineMethod({
    name: 'fork.devices.markOwn',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkDeviceMarkOwnParams,
    handler: async (params, context) =>
      markForkOwnerDevice(context.caller, params.deviceId, params.own)
  }),
  // BAD-1733: a desktop paired here names which phones it relays here its owner marked on it.
  defineMethod({
    name: FORK_DELEGATED_OWNER_MARKS_METHOD,
    // As the delegated device sync it follows: paired desktops lack host-admin.
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkDelegatedOwnerMarksParams,
    handler: (params, context) => forkTakeDelegatedOwnerMarks(params, context)
  }),
  defineMethod({
    name: 'fork.devices.approve',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkDeviceTargetParams,
    // BAD-1374: an agent's approval waits for a person in the app.
    handler: async (params, context) =>
      forkApproveDevicePerson(
        context,
        params.target,
        { agentMarker: params.callerAgentMarker, terminalHandle: params.callerTerminalHandle },
        () => approveForkDevice(params.target)
      )
  }),
  defineMethod({
    name: 'fork.devices.deny',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkDeviceTargetParams,
    // BAD-1393: an agent's deny or revoke waits for a person, as approve does.
    handler: async (params, context) => {
      await forkRequireOwnerPerson(context, 'deny-device', params, `Device: ${params.target}.`)
      return denyForkDevice(params.target)
    }
  }),
  defineMethod({
    name: 'fork.devices.revoke',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkDeviceTargetParams,
    handler: async (params, context) => {
      await forkRequireOwnerPerson(context, 'revoke-device', params, `Device: ${params.target}.`)
      return revokeForkDevice(params.target)
    }
  }),
  // BAD-2374: a device kept for good, however long it goes unused.
  defineMethod({
    name: 'fork.devices.keep',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkDeviceKeepParams,
    handler: async (params, context) => {
      await forkRequireOwnerPerson(context, 'keep-device', params, `Device: ${params.target}.`)
      return keepForkDevice(params.target, params.keep)
    }
  })
] as const
