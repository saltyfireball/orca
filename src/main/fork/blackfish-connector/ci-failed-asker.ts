// Fork hook for connector-triggers.ts (BAD-1960, widened by BAD-2001): a GitHub event that puts a
// pull request's code in front of a rule (opened, pushed, marked ready) or reports a failed CI run of
// it starts a run only when its actor is the bot's owner, someone on the bot's GitHub Who can ask,
// or a person the rule's own from= names. The rule's agent reads that branch, so an outsider's pull
// request (from a fork or any branch) must not start it on its own: nobody but those people may hand
// the owner's agent their code. Any cloud's delivery is checked, whatever that cloud already
// filtered. A refused delivery is kept as a skipped run with the reason, so the owner can see it.
// ci_passed, ci_finished and workflow_finished are not checked: their rules follow the one pull
// request (subject=) or run (run=) the owner named and take no from= (automation-github-triggers.ts).
import type { Automation } from '../../../shared/automations/automation-definition'
import { botMembersFrom, type Bot, type BotMember } from '../../../shared/bot-types'

type Rule = { source: string; event: string; from?: readonly string[] }

// Events a rule with no subject= hears from any pull request, whose run reads the actor's branch.
const BRANCH_EVENTS: ReadonlySet<string> = new Set([
  'pr_opened',
  'pr_pushed',
  'pr_ready',
  'ci_failed'
])

export const GITHUB_OUTSIDE_REASON = 'Outside contributor:'

export function forkGitHubFromOutside(
  trigger: Rule,
  actorId: string,
  fromOwner: boolean,
  members: readonly BotMember[] | undefined
): boolean {
  if (trigger.source !== 'github' || !BRANCH_EVENTS.has(trigger.event) || fromOwner) {
    return false
  }
  if (trigger.from?.includes(actorId)) {
    return false
  }
  return !botMembersFrom(members ?? [], 'github').some((member) => member.id === actorId)
}

/** Why a delivery its rule otherwise takes starts nothing (the skipped run's reason), or null. */
export function forkGitHubOutside(
  automations: readonly Pick<Automation, 'id' | 'on'>[],
  bots: readonly (Pick<Bot, 'id'> & Partial<Pick<Bot, 'members'>>)[],
  delivery: {
    automationId: string
    triggerId: string
    botId: string
    event: { actorId: string; fromOwner?: true; actor?: string }
  }
): string | null {
  const trigger = automations
    .find((entry) => entry.id === delivery.automationId)
    ?.on?.find((rule) => rule.id === delivery.triggerId)
  const members = bots.find((entry) => entry.id === delivery.botId)?.members
  const { actorId, fromOwner, actor } = delivery.event
  return trigger &&
    'event' in trigger &&
    forkGitHubFromOutside(trigger, actorId, fromOwner === true, members)
    ? forkGitHubOutsideReason(trigger.event, actor)
    : null
}

function forkGitHubOutsideReason(event: string, actor: string | undefined): string {
  const who = actor ? `${actor} is` : 'Its sender is'
  return `${GITHUB_OUTSIDE_REASON} ${who} not the bot's owner, on its GitHub Who can ask, or named in the rule's from=, so this github.${event} started nothing. Add them to Who can ask or to the rule's from= to let their pull requests start it.`
}
