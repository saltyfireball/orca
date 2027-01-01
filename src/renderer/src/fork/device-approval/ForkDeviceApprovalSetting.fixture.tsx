import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { ForkPairedDevice } from '#shared/fork/device-approval'
import { ForkDeviceApprovalSetting } from './ForkDeviceApprovalSetting'

const DAY = 24 * 60 * 60_000
const NOW = Date.UTC(2026, 10, 20, 15, 1)

function device(name: string, rest: Partial<ForkPairedDevice>): ForkPairedDevice {
  return {
    deviceId: name,
    name,
    scope: 'runtime',
    status: 'approved',
    pairedAt: NOW - 200 * DAY,
    lastSeenAt: NOW,
    ...rest
  }
}

const DEVICES = [
  device('Travel laptop', { unused: { state: 'counting', endsAt: NOW + 88 * DAY, warned: false } }),
  device('Spare phone', {
    scope: 'mobile',
    ownerMarked: true,
    unused: { state: 'counting', endsAt: NOW + 9 * DAY, warned: true }
  }),
  device('Old tablet', {
    scope: 'mobile',
    status: 'waiting',
    code: 'K7MQ-4PXA',
    unused: { state: 'ended', endedAt: NOW - DAY, lastUsedAt: NOW - 91 * DAY }
  }),
  device('build-box', { unused: { state: 'kept', by: 'server' } })
]

// Fork (BAD-2374): devices that count down, were warned of, ended and are kept.
export const unusedDevices = defineFixture({
  width: 680,
  setup: () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card reads only this list reply.
    window.api.runtime.call = (async () => ({
      ok: true,
      id: 'fixture',
      result: { enabled: false, devices: DEVICES },
      _meta: { runtimeId: 'fixture' }
    })) as unknown as typeof window.api.runtime.call
  },
  render: () => (
    <ForkDeviceApprovalSetting
      settings={getDefaultSettings('/home/dev')}
      updateSettings={() => {}}
    />
  )
})
