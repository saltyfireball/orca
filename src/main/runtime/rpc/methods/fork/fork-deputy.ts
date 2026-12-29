// The owner's deputy (BAD-1505, FORK.md "The owner's deputy"): the grant's status, its log, and the
// one act method the deputy bot calls (`orca deputy ...`, orca-mcp). The grant itself is set only in
// the desktop app's Settings (`forkDeputyGrant`, an agent-limit key `orca settings` refuses).
import {
  FORK_DEPUTY_ACT_METHOD,
  FORK_DEPUTY_LOG_METHOD,
  FORK_DEPUTY_STATUS_METHOD,
  ForkDeputyActParams,
  ForkDeputyLogParams,
  ForkDeputyStatusParams,
  type ForkDeputyStatus
} from '../../../../../shared/fork/deputy'
import { forkDeputyAct } from '../../../../fork/deputy/deputy-act'
import { forkDeputyGrantOf, forkDeputyOfSession } from '../../../../fork/deputy/deputy-grant'
import { readForkDeputyLog } from '../../../../fork/deputy/deputy-log'
import { defineMethod } from '../../core'

export const FORK_DEPUTY_METHODS = [
  defineMethod({
    name: FORK_DEPUTY_STATUS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkDeputyStatusParams,
    handler: (_params, context): ForkDeputyStatus => {
      const grant = forkDeputyGrantOf(context.runtime)
      const bot =
        grant && context.runtime.parts.bots.records.list().find((entry) => entry.id === grant.botId)
      return {
        grant: grant
          ? {
              botId: grant.botId,
              bot: bot?.name ?? grant.botName,
              ownerName: grant.ownerName ?? null,
              grantedAt: grant.grantedAt
            }
          : null,
        you: forkDeputyOfSession(context, grant) !== null
      }
    }
  }),
  defineMethod({
    name: FORK_DEPUTY_LOG_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkDeputyLogParams,
    handler: async (params) => ({ entries: await readForkDeputyLog(params.limit) })
  }),
  defineMethod({
    name: FORK_DEPUTY_ACT_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkDeputyActParams,
    handler: (params, context) => forkDeputyAct(params, context)
  })
]
