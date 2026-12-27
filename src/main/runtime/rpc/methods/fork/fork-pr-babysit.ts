// PR babysitter (FORK.md, SLRM-2386): the runtime RPC behind `orca babysit`. Each host answers for
// the chats that run on it, so `--environment` reaches a headless server's babysitter.
import { defineMethod } from '../../core'
import {
  FORK_PR_BABYSIT_METHODS as NAMES,
  ForkPrBabysitListParams,
  ForkPrBabysitStartParams,
  ForkPrBabysitStopParams
} from '../../../../../shared/fork/pr-babysit-wire'
import {
  listForkPrBabysit,
  startForkPrBabysit,
  stopForkPrBabysit
} from '../../../../fork/pr-babysit/pr-babysit-hooks'
import { forkPrBabysitStuckPerson } from '../../../../fork/pr-babysit/pr-babysit-caller'

export const FORK_PR_BABYSIT_RPC_METHODS = [
  defineMethod({
    name: NAMES.list,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkPrBabysitListParams,
    handler: async () => listForkPrBabysit()
  }),
  defineMethod({
    name: NAMES.start,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkPrBabysitStartParams,
    // BAD-1671: on a stuck pull request an agent's start waits for a person.
    handler: async (params, context) => {
      await forkPrBabysitStuckPerson(context, params, 'orca babysit')
      return startForkPrBabysit(params.pr)
    }
  }),
  defineMethod({
    name: NAMES.stop,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkPrBabysitStopParams,
    handler: async (params, context) => {
      await forkPrBabysitStuckPerson(context, params, 'orca babysit stop')
      return stopForkPrBabysit(params.pr)
    }
  })
] as const
