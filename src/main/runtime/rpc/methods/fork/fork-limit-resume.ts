// Limit resume (FORK.md, SLRM-2309): `orca limits`. List what is parked on a usage limit on this
// host, resume one now, or cancel its resume. No call carries text: the resume message is only the
// host's own setting.
import { defineMethod } from '../../core'
import {
  ForkLimitsListParams,
  ForkLimitsResumeNowParams,
  ForkLimitsTargetParams,
  type ForkLimitsActionResult,
  type ForkLimitsListResult
} from '../../../../../shared/fork/limit-resume-wire'
import {
  forkLimitResumeCancel,
  forkLimitResumeEntries,
  forkLimitResumeNow
} from '../../../../fork/limit-resume/limit-resume-service'
import { FORK_POOLED_LIMITS_METHODS } from './fork-pooled-limits'
import { forkAgentCaller } from '../../../../fork/agent-send-caller/agent-send-caller'

export const FORK_LIMIT_RESUME_METHODS = [
  defineMethod({
    name: 'fork.limits.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkLimitsListParams,
    handler: async (): Promise<ForkLimitsListResult> => ({
      now: Date.now(),
      entries: await forkLimitResumeEntries()
    })
  }),
  defineMethod({
    name: 'fork.limits.resumeNow',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkLimitsResumeNowParams,
    // BAD-1439: an agent's resume-now is refused while Pause all is on, or into a paused bot's chat.
    handler: async (params, ctx): Promise<ForkLimitsActionResult> => {
      const agent = await forkAgentCaller(ctx, params)
      return forkLimitResumeNow(params.id, agent ? { agent, runtime: ctx.runtime } : null)
    }
  }),
  defineMethod({
    name: 'fork.limits.cancel',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkLimitsTargetParams,
    handler: (params): Promise<ForkLimitsActionResult> => forkLimitResumeCancel(params.id)
  }),
  // Pooled limits (SLRM-2392): `orca limits usage`, in the same fork.limits group.
  ...FORK_POOLED_LIMITS_METHODS
] as const
