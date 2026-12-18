// Fork hook for connector-triggers.ts (BAD-1960): a github.ci_failed delivery starts a run only when
// the run it reports was started by the bot's owner, someone on the bot's GitHub Who can ask, or a
// person the rule's own from= names. The rule's agent reads the failing branch, so a failed run an
// outsider started (their pull request, from a fork or any branch) must not start it on its own:
// nobody but those people may hand the owner's agent their code. Any cloud's delivery is checked,
// whatever that cloud already filtered.
import { botMembersFrom, type BotMember } from '../../../shared/bot-types'

type Rule = { source: string; event: string; from?: readonly string[] }

export function forkCiFailedFromOutside(
  trigger: Rule,
  actorId: string,
  fromOwner: boolean,
  members: readonly BotMember[] | undefined
): boolean {
  if (trigger.source !== 'github' || trigger.event !== 'ci_failed' || fromOwner) {
    return false
  }
  if (trigger.from?.includes(actorId)) {
    return false
  }
  return !botMembersFrom(members ?? [], 'github').some((member) => member.id === actorId)
}
