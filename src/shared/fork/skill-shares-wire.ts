// The phone's read of the computer's skill links (FORK.md, BAD-2164).
export const FORK_SKILL_SHARES_LIST_METHOD = 'fork.skillShares.list'

export type ForkSkillShares =
  | { status: 'ok'; value: { name: string; url: string; createdAt: string }[] }
  | { status: 'unconfigured' | 'reconnect-required' }
