// BAD-2016 (FORK.md "Build slots"): `orca gate run|list`. Each host answers for its own slots.
import { defineMethod } from '../../core'
import {
  ForkGateAcquireParams,
  ForkGateListParams,
  ForkGateTicketParams
} from '../../../../../shared/fork/gate'
import {
  forkGateAcquire,
  forkGateRelease,
  forkGateRenew,
  forkGateSnapshot
} from '../../../../fork/gate/gate-service'

export const FORK_GATE_METHODS = [
  defineMethod({
    name: 'fork.gate.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkGateListParams,
    handler: async () => forkGateSnapshot()
  }),
  defineMethod({
    name: 'fork.gate.acquire',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkGateAcquireParams,
    handler: async (params, ctx) => forkGateAcquire(params, ctx.forkSocketPeerPid)
  }),
  defineMethod({
    name: 'fork.gate.renew',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkGateTicketParams,
    handler: async (params) => forkGateRenew(params.ticket)
  }),
  defineMethod({
    name: 'fork.gate.release',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkGateTicketParams,
    handler: async (params, ctx) => forkGateRelease(params.ticket, ctx.forkSocketPeerPid)
  })
] as const
