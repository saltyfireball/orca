// One source event, read from a verified webhook, on its way to the hosts of the account that owns it.
import type { ConnectorSourceEvent, ConnectorSourceTriggerEvent } from '../../../packages/connector-contract/src/trigger-messages'

export type IngressSource = 'github' | 'linear' | 'slack'

export type IngressEvent = {
  source: IngressSource
  // The installation (GitHub), organization (Linear) or team (Slack) it came from.
  workspaceId: string
  // What rules are matched against (the contract's matcher).
  match: ConnectorSourceEvent
  // What a trigger delivery quotes; fromOwner is set per account when it is routed.
  quote: Omit<ConnectorSourceTriggerEvent, 'fromOwner' | 'onOwnerMessage' | 'viaAccount' | 'webhook'>
  // The conversation its delivery names: the event's thread, PR or issue.
  conversationId: string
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
      if ((next === undefined || !/[a-z0-9_-]/.test(next)) && (before === '' || !/[a-z0-9_]/.test(before!))) {
        return true
      }
      at = lower.indexOf(wanted, at + 1)
    }
    return false
  })
}
