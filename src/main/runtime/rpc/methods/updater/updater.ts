import { defineMethod } from '../../core'
import {
  checkRemoteServerUpdater,
  downloadRemoteServerUpdater,
  getRemoteServerUpdaterSnapshot,
  installRemoteServerUpdater
} from '../../../hosts/management/remote-server-updater'
import {
  UpdaterCheckParams,
  UpdaterInstallParams
} from '../../../../../shared/rpc-contract/updater/updater-params'
import { readUpdateRestartImpact } from '../../../hosts/management/update-restart-impact'
import { forkHoldHostUpdaterMethods } from '../../../../fork/server-update/host-updater-person'

// Fork (BAD-1735): the orca CLI calling check, download or install by hand asks a person first.
export const UPDATER_METHODS = forkHoldHostUpdaterMethods([
  defineMethod({
    name: 'updater.getStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, { runtime }) => getRemoteServerUpdaterSnapshot(runtime.getRuntimeId())
  }),
  defineMethod({
    name: 'updater.check',
    permission: 'host-admin',
    share: 'not-shared',
    params: UpdaterCheckParams,
    handler: (params, { runtime }) => checkRemoteServerUpdater(runtime.getRuntimeId(), params)
  }),
  defineMethod({
    name: 'updater.download',
    permission: 'host-admin',
    share: 'not-shared',
    params: null,
    handler: (_params, { runtime }) => downloadRemoteServerUpdater(runtime.getRuntimeId())
  }),
  defineMethod({
    name: 'updater.install',
    permission: 'host-admin',
    share: 'not-shared',
    params: UpdaterInstallParams,
    handler: (params, { runtime }) => installRemoteServerUpdater(runtime.getRuntimeId(), params)
  }),
  // A remote client's restart confirm names exactly what the update would stop.
  defineMethod({
    name: 'updater.restartImpact',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: () => readUpdateRestartImpact()
  })
] as const)
