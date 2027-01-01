import type { ForkStateBackupStatus } from '#shared/fork/state-backup'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ForkStateBackupSetting } from './ForkStateBackupSetting'

const NOW = Date.UTC(2026, 10, 20, 15, 1)
const OFF: ForkStateBackupStatus = {
  on: false,
  folder: null,
  keep: 7,
  hasKey: false,
  running: false,
  last: null,
  failure: null,
  cannotProtectKey: null,
  keyWarning: null
}
const ON: ForkStateBackupStatus = {
  ...OFF,
  on: true,
  folder: '/Volumes/Spare/orca',
  hasKey: true,
  last: {
    at: NOW,
    path: '/Volumes/Spare/orca/orca-backup-2026-11-20T150100.orcabackup',
    bytes: 48_200_000
  }
}
const KEY = Array.from({ length: 16 }, () => 'AB12').join('-')

const answering = (status: ForkStateBackupStatus) => () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card reads only these replies.
  window.api.runtime.call = (async ({ method }: { method: string }) => ({
    ok: true,
    id: 'fixture',
    result: method === 'fork.stateBackup.key' ? { key: KEY } : status,
    _meta: { runtimeId: 'fixture' }
  })) as unknown as typeof window.api.runtime.call
}

// Fork (BAD-2358): before a folder is picked.
export const stateBackupOff = defineFixture({
  width: 680,
  setup: answering(OFF),
  render: () => <ForkStateBackupSetting />
})

export const stateBackupOn = defineFixture({
  width: 680,
  setup: answering(ON),
  render: () => <ForkStateBackupSetting />
})

export const stateBackupFailed = defineFixture({
  width: 680,
  setup: answering({
    ...ON,
    failure: {
      at: NOW + 86_400_000,
      error: 'The backup folder is missing: /Volumes/Spare/orca. Is its disk connected?'
    }
  }),
  render: () => <ForkStateBackupSetting />
})

export const stateBackupRefused = defineFixture({
  width: 680,
  setup: answering({ ...OFF, cannotProtectKey: 'No keyring answers on this computer.' }),
  render: () => <ForkStateBackupSetting />
})
