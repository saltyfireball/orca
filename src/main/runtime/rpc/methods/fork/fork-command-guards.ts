// Command guards (FORK.md, BAD-686): `orca command-guards`. The audit list of blocked commands,
// the rules and which agents are guarded, and a per-project (or host-wide) allow for one rule.
// No call carries a command to run.
import { defineMethod } from '../../core'
import {
  ForkCommandGuardsAllowParams,
  ForkCommandGuardsListParams,
  ForkCommandGuardsStatusParams
} from '../../../../../shared/fork/command-guards-wire'
import {
  forkCommandGuardList,
  forkCommandGuardSetAllow
} from '../../../../fork/command-guards/command-guards-live'
import { lastUnansweredCommandGuard } from '../../../../fork/command-guards/command-guards-fallback-file'
import { forkCommandGuardStatus } from '../../../../fork/command-guards/command-guards-status'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { forkRequireOwnerPerson } from '../../../../fork/pairing-person/pairing-person-rpc'

export const FORK_COMMAND_GUARDS_METHODS = [
  defineMethod({
    name: 'fork.commandGuards.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCommandGuardsListParams,
    handler: async () => forkCommandGuardList()
  }),
  defineMethod({
    name: 'fork.commandGuards.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCommandGuardsStatusParams,
    handler: async () => ({
      ...forkCommandGuardStatus(agentHookServer.getStatusSnapshot()),
      unanswered: await lastUnansweredCommandGuard()
    })
  }),
  defineMethod({
    name: 'fork.commandGuards.allow',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCommandGuardsAllowParams,
    // BAD-1393: an agent's change, either way, waits for a person.
    handler: async (params, ctx) => {
      await forkRequireOwnerPerson(
        ctx,
        'command-guard-rule',
        params,
        `Rule ${params.rule}: ${params.allowed ? 'allowed' : 'on again'} ${params.project ? `in ${params.project}` : 'everywhere'}.`
      )
      return forkCommandGuardSetAllow(params.rule, params.project, params.allowed)
    }
  })
] as const
