// BAD-2369 (FORK.md "Removing a project names its workers in other projects").
import { defineMethod } from '../../core'
import {
  ForkProjectWorkersLeftParams,
  ForkProjectWorkersStopParams,
  type ForkProjectWorkersLeft,
  type ForkProjectWorkersStopped
} from '#shared/fork/project-workers-left'
import {
  forkReadProjectWorkersLeft,
  forkStopProjectWorkersLeft
} from '../../../../fork/project-workers-left/project-workers-left'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

export const FORK_PROJECT_WORKERS_LEFT_METHODS = [
  defineMethod({
    name: 'fork.projectWorkersLeft.read',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkProjectWorkersLeftParams,
    handler: ({ projects }, { runtime }): ForkProjectWorkersLeft =>
      forkReadProjectWorkersLeft(runtime, projects)
  }),
  defineMethod({
    name: 'fork.projectWorkersLeft.stop',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkProjectWorkersStopParams,
    handler: async ({ dispatchIds }, ctx): Promise<ForkProjectWorkersStopped> => {
      if (!isPersonCaller(ctx)) {
        throw new OrchestrationError(
          'owner_required',
          'Only a person can stop these workers here. An agent stops its own with worker-stop.'
        )
      }
      return await forkStopProjectWorkersLeft(ctx.runtime, dispatchIds)
    }
  })
] as const
