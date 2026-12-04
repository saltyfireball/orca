// Limit stops (FORK.md, BAD-1266): a chat stopped at its usage limit, as `orca bot chats` and
// `orca agent list|show` show it, the Home chat's notice when mail waits behind it, and the
// `fork.chat.continue` contract behind `orca chat continue`. Pure.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  formatUsageLimitResetClock,
  type AgentSessionUsageLimitWindow
} from '../agent-session/failures/agent-session-usage-limit'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../agent-session/identity/orca-session-address-prefix'
import { forkAgentSendCallerFields } from './agent-send-caller'

/** A limit's reset this far off is not waited for in silence: the Home chat hears of it. */
export const LIMIT_STOP_NOTICE_MIN_WAIT_MS = 60 * 60_000

/** A chat stopped at its usage limit. Times are epoch ms. */
export type ForkLimitStop = {
  /** The provider's own limit line, e.g. "You've hit your weekly limit"; null when it gave none. */
  text: string | null
  window: AgentSessionUsageLimitWindow | null
  resetsAt: number | null
  /** When Orca continues it by itself; null when it will not. */
  continuesAt: number | null
  /** The Claude account the chat runs on; null for another agent or when unknown. */
  account: { id: string | null; label: string } | null
  /** Messages waiting behind the stopped turn. */
  heldMessages: number
  /** The command that continues it now. */
  continueCommand: string
}

const WINDOW_WORDS: Record<AgentSessionUsageLimitWindow, string> = {
  session: 'session (5-hour) limit',
  weekly: 'weekly limit',
  weeklyModel: 'weekly limit for its model',
  credits: 'credits'
}

export function forkLimitStopWhat(stop: Pick<ForkLimitStop, 'text' | 'window'>): string {
  if (stop.text) {
    return JSON.stringify(stop.text.replace(/\s+/g, ' ').slice(0, 200))
  }
  return stop.window ? WINDOW_WORDS[stop.window] : 'usage limit'
}

export function forkChatContinueCommand(sessionId: string): string {
  return `orca chat continue ${ORCA_SESSION_ADDRESS_PREFIX}${sessionId}`
}

function messages(count: number): string {
  return `${count} message${count === 1 ? '' : 's'}`
}

/** The lines a listed chat adds: what stopped it, when it resets, its account and held mail. */
export function forkLimitStopLines(
  row: { forkLimitStop?: ForkLimitStop },
  now = Date.now()
): string[] {
  const stop = row.forkLimitStop
  if (!stop) {
    return []
  }
  const parts = [
    `stopped at its usage limit: ${forkLimitStopWhat(stop)}`,
    stop.resetsAt !== null
      ? `resets ${formatUsageLimitResetClock(stop.resetsAt, now)}`
      : 'reset unknown',
    stop.continuesAt !== null
      ? `Orca continues it ${formatUsageLimitResetClock(stop.continuesAt, now)}`
      : 'Orca will not continue it on its own',
    ...(stop.account ? [`account ${stop.account.label}`] : []),
    ...(stop.heldMessages > 0 ? [`${messages(stop.heldMessages)} held`] : [])
  ]
  return [`  limit: ${parts.join(' · ')}`, `  continue now: ${stop.continueCommand}`]
}

/** Another subscription account on the host, as the notice names it. */
export type LimitStopAlternative = {
  accountId: string | null
  label: string
  usage: 'room' | 'unknown'
}

/** The Home chat's notice for a chat stopped with a reset far off. */
export function forkLimitStopNotice(input: {
  chatName: string
  sessionId: string
  stop: Pick<ForkLimitStop, 'text' | 'window' | 'resetsAt' | 'continuesAt' | 'heldMessages'>
  alternatives: readonly LimitStopAlternative[]
  now: number
}): { subject: string; body: string } {
  const { stop, now } = input
  const command = forkChatContinueCommand(input.sessionId)
  const reset =
    stop.resetsAt !== null ? formatUsageLimitResetClock(stop.resetsAt, now) : 'at an unknown time'
  const lines = [
    `${input.chatName} (${ORCA_SESSION_ADDRESS_PREFIX}${input.sessionId}) stopped at its usage limit: ${forkLimitStopWhat(stop)}.`,
    `The limit resets ${reset}. ${
      stop.continuesAt !== null
        ? `Orca continues the chat by itself at ${formatUsageLimitResetClock(stop.continuesAt, now)}.`
        : 'Orca will not continue the chat by itself.'
    }`,
    stop.heldMessages > 0
      ? `${messages(stop.heldMessages)} ${stop.heldMessages === 1 ? 'waits' : 'wait'} behind the stopped turn, unread until it continues.`
      : 'No messages wait behind it yet.'
  ]
  if (input.alternatives.length > 0) {
    const named = input.alternatives.map(
      (account) =>
        `${account.label} (${account.usage === 'room' ? 'its usage shows room' : 'no usage reading'})`
    )
    lines.push(
      `Other subscription accounts on this computer that may have room: ${named.join(', ')}. Orca does not move the chat by itself.`,
      `Move it and continue now: ${command} --account <id or email>`
    )
  }
  lines.push(`Continue it now: ${command} [--model <id>]`, 'This is sent once per stop.')
  return { subject: `${input.chatName} stopped at its usage limit`, body: lines.join('\n') }
}

export const FORK_CHAT_CONTINUE_METHOD = 'fork.chat.continue'

export const ForkChatContinueParams = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1).max(512),
    /** Move the chat to this Claude account first; null is System default. */
    accountId: z.string().min(1).max(200).nullable().optional(),
    /** Switch the chat's model first. */
    model: z.string().min(1).max(200).optional(),
    // BAD-1439: who runs it, as `agent.send` reports (BAD-1390); an agent's continue is not the person's.
    ...forkAgentSendCallerFields()
  })
)
export type ForkChatContinueParams = z.infer<typeof ForkChatContinueParams>

export type ForkChatContinueRefusal =
  | 'not-a-chat'
  | 'not-stopped'
  | 'account-move-failed'
  | 'model-refused'
  | 'refused'
  /** BAD-1439: an agent's continue while Pause all is on or into a paused bot's own chat. */
  | 'paused'
  /** BAD-1439: an agent asked for --account or --model. */
  | 'needs-person'

export type ForkChatContinueResult =
  | {
      continued: true
      sessionId: string
      /** Messages that were waiting behind the stopped turn; they go once the continue's turn ends. */
      heldMessages: number
      movedTo?: string
      model?: string
    }
  | { continued: false; sessionId?: string; reason: ForkChatContinueRefusal; detail?: string }

export function forkChatContinueText(result: ForkChatContinueResult): string {
  if (result.continued) {
    const first = [
      ...(result.movedTo ? [`moved it to ${result.movedTo}`] : []),
      ...(result.model ? [`switched it to ${result.model}`] : [])
    ]
    return [
      `Continued chat ${result.sessionId}${first.length > 0 ? ` (${first.join(', ')})` : ''}.`,
      result.heldMessages > 0
        ? `${messages(result.heldMessages)} held behind the stopped turn go once this turn ends.`
        : 'No messages were waiting behind it.'
    ].join(' ')
  }
  const detail = result.detail ? `: ${result.detail}` : '.'
  switch (result.reason) {
    case 'not-a-chat':
      return 'That ID names a terminal agent, not a chat.'
    case 'not-stopped':
      return `Chat ${result.sessionId} is not stopped at a usage limit; nothing to continue.`
    case 'account-move-failed':
      return `The chat could not move to that account${detail}`
    case 'model-refused':
      return `The chat did not take that model${detail}`
    case 'refused':
      return `The chat did not continue${detail}`
    case 'paused':
    case 'needs-person':
      return result.detail ?? 'The chat did not continue.'
  }
}
