// One source event, read from a verified webhook, on its way to the hosts of the account that owns it.
import type {
  ConnectorSourceEvent,
  ConnectorSourceTriggerEvent
} from '../../../packages/connector-contract/src/trigger-messages'

export type IngressSource = 'github' | 'linear' | 'slack'

export type IngressEvent = {
  source: IngressSource
  // The installation (GitHub), organization (Linear) or team (Slack) it came from.
  workspaceId: string
  // What rules are matched against (the contract's matcher).
  match: ConnectorSourceEvent
  // What a trigger delivery quotes; fromOwner is set per account when it is routed.
  quote: Omit<
    ConnectorSourceTriggerEvent,
    'fromOwner' | 'onOwnerMessage' | 'viaAccount' | 'webhook'
  >
  // The conversation its delivery names: the event's thread, PR or issue.
  conversationId: string
  // BAD-1893. A message a person wrote (a comment, an issue or PR body, a Slack message), which may
  // start or continue a bot conversation (conversations.ts). Absent for state changes.
  message?: SourceMessage
  // Only a bot conversation may take it; no automation rule is matched against it.
  conversationOnly?: true
  // BAD-1896. What the source verified about the actor beyond their id (Linear: their email), for a
  // Request access ask.
  actorDetail?: string
  // BAD-1917. The repository (GitHub), team (Linear) or channel (Slack) it happened in. open: every
  // member of the workspace sees it (a public repository or channel); otherwise only an account whose
  // person proved they see that container hears it, besides the installation's owner.
  container?: { id: string; open: boolean }
  // BAD-1941. Routed only the first time any delivery carries this key (ci_failed: once per commit,
  // or once per run for a scheduled or dispatched run, BAD-2024).
  oncePer?: string
  // BAD-2300. It may have changed whether a pull request of its repository merges cleanly: the one with
  // this number, or any of them (null).
  mergeCheck?: { number: number | null }
}

/** Where a bot's reply to a conversation is posted. */
export type PostTarget =
  | { source: 'github'; installationId: string; fullName: string; number: number }
  | { source: 'linear'; organizationId: string; issueId: string }
  | { source: 'slack'; teamId: string; channel: string; threadTs: string }

export type SourceMessage = {
  // One message, however many events its webhook made (a comment and its mention share it).
  key: string
  // The asker's message as written, mention included.
  text: string
  mentioned: boolean
  target: PostTarget
  place: {
    kind:
      | 'direct_message'
      | 'group_message'
      | 'public_channel'
      | 'private_channel'
      | 'channel'
      | 'issue'
      | 'pull_request'
    id: string
  }
}

/** The event as routed to one account: who its owner and its app's own user are in the source. */
export type RoutedEvent = IngressEvent & { ownerUserId: string; botUserId: string }

/** `@name` as a whole word, in any case. */
export function mentions(text: string | undefined, names: readonly string[]): boolean {
  if (!text) {
    return false
  }
  const lower = text.toLowerCase()
  return names.some((name) => {
    const wanted = `@${name.replace(/^@/, '').toLowerCase()}`
    let at = lower.indexOf(wanted)
    while (at !== -1) {
      const next = lower[at + wanted.length]
      const before = at === 0 ? '' : lower[at - 1]
      if (
        (next === undefined || !/[a-z0-9_-]/.test(next)) &&
        (before === '' || !/[a-z0-9_]/.test(before!))
      ) {
        return true
      }
      at = lower.indexOf(wanted, at + 1)
    }
    return false
  })
}
