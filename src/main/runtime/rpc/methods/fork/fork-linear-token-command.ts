// Linear from a token command (BAD-1387 follow-up, FORK.md "Linear on a host without Orca Cloud"):
// the Settings card reads and sets forkLinearTokenCommand on the host its picker names. The setting
// runs a command, so a write is taken only from a paired client (a window paired to this host),
// never from an unstamped local caller (this host's own `orca` CLI and the agents that run it) and
// never from the `orca` CLI over a device's pairing (`--environment`, isAgentRpcCaller).
// `orca settings` refuses the key everywhere (settings-access.ts, runs-command).
import { homedir } from 'node:os'
import { defineMethod, type RpcContext } from '../../core'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import {
  FORK_LINEAR_TOKEN_COMMAND_LOCAL_CLI_REFUSAL,
  FORK_LINEAR_TOKEN_COMMAND_SET_METHOD,
  FORK_LINEAR_TOKEN_COMMAND_STATUS_METHOD,
  ForkLinearTokenCommandSetParams
} from '../../../../../shared/fork/linear-token-command-host'
import { FORK_LINEAR_TOKEN_COMMAND_KEY } from '../../../../../shared/fork/linear-token-command'
import { readLinearTokenCommandStatus } from '../../../../fork/linear-token-command/linear-token-command-host'
import { forkApplyThroughSettingsSet } from '../../../../fork/settings-cli/settings-cli-apply'
import {
  forkApplyHeadlessSettings,
  forkIsHeadlessSettingsHost
} from '../../../../fork/settings-cli/settings-cli-headless'

function settingsOf(ctx: RpcContext): Record<string, unknown> {
  return {
    ...getDefaultSettings(homedir()),
    ...ctx.runtime.parts.host.requireStore().getSettings()
  }
}

export const FORK_LINEAR_TOKEN_COMMAND_METHODS = [
  defineMethod({
    name: FORK_LINEAR_TOKEN_COMMAND_STATUS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, ctx) => readLinearTokenCommandStatus(settingsOf(ctx))
  }),
  defineMethod({
    name: FORK_LINEAR_TOKEN_COMMAND_SET_METHOD,
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkLinearTokenCommandSetParams,
    handler: async ({ command }, ctx) => {
      if (ctx.callerScope?.kind !== 'runtime-paired' || isAgentRpcCaller(ctx.caller)) {
        throw new Error(FORK_LINEAR_TOKEN_COMMAND_LOCAL_CLI_REFUSAL)
      }
      const update = { [FORK_LINEAR_TOKEN_COMMAND_KEY]: command.trim() }
      await (forkIsHeadlessSettingsHost()
        ? forkApplyHeadlessSettings(ctx.runtime.parts.host.requireStore(), update)
        : forkApplyThroughSettingsSet(update))
      return readLinearTokenCommandStatus(settingsOf(ctx))
    }
  })
]
