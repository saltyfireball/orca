// Settings from the CLI (FORK.md): `orca settings` reads the whole global settings object and
// writes it through the app's own `settings:set` path. Reading needs no more than any other
// workspace command; writing needs the permission upstream's `settings.update` needs, and an
// agent's write of a key that limits agents a person's yes (BAD-1393). A host with no desktop app
// (`orca serve`) writes its own settings store instead.
import { homedir } from 'node:os'
import { defineMethod, type RpcContext } from '../../core'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import {
  ForkSettingsGetParams,
  ForkSettingsUpdateParams
} from '../../../../../shared/fork/settings-wire'
import {
  forkApplyThroughSettingsSet,
  readForkSettings,
  updateForkSettings,
  type ForkSettingsCliDeps
} from '../../../../fork/settings-cli/settings-cli-apply'
import {
  forkApplyHeadlessSettings,
  forkHeadlessSettingRefusal,
  forkIsHeadlessSettingsHost
} from '../../../../fork/settings-cli/settings-cli-headless'
import { forkRequireOwnerPerson } from '../../../../fork/pairing-person/pairing-person-rpc'
import type { PairingCallerReport } from '../../../../../shared/fork/pairing-person'

function deps(ctx: RpcContext, report: PairingCallerReport = {}): ForkSettingsCliDeps {
  const store = ctx.runtime.parts.host.requireStore()
  const read = {
    getSettings: () => ({ ...store.getSettings() }),
    getDefaults: () => ({ ...getDefaultSettings(homedir()) }),
    // BAD-1393: an agent's write of a key that limits agents waits for a person.
    requirePerson: (keys: string[]) =>
      forkRequireOwnerPerson(ctx, 'guard-setting', report, `Settings: ${keys.join(', ')}.`)
  }
  if (!forkIsHeadlessSettingsHost()) {
    return { ...read, apply: forkApplyThroughSettingsSet }
  }
  return {
    ...read,
    apply: (update) => forkApplyHeadlessSettings(store, update),
    refuse: forkHeadlessSettingRefusal
  }
}

export const FORK_SETTINGS_METHODS = [
  defineMethod({
    name: 'fork.settings.get',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkSettingsGetParams,
    handler: async (_params, ctx) => readForkSettings(deps(ctx))
  }),
  defineMethod({
    name: 'fork.settings.update',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkSettingsUpdateParams,
    handler: async (params, ctx) => updateForkSettings(deps(ctx, params), params)
  })
]
