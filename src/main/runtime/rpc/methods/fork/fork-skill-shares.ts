// Shared links on the phone (FORK.md, BAD-2164): the computer's skill links, to read only.
import { defineMethod } from '../../core'
import { FORK_SKILL_SHARES_LIST_METHOD, type ForkSkillShares } from '#shared/fork/skill-shares-wire'

export const FORK_SKILL_SHARE_METHODS = [
  defineMethod({
    name: FORK_SKILL_SHARES_LIST_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    // The paired desktop owns the cloud session. A phone reads the links; stopping stays there.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }): Promise<ForkSkillShares> => {
      const result = await runtime.listOwnedSkillShares({})
      return result.status === 'ok'
        ? {
            status: 'ok',
            value: result.value.map(({ name, url, createdAt }) => ({ name, url, createdAt }))
          }
        : { status: result.status }
    }
  })
] as const
