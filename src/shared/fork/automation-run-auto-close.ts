// Auto-close finished automation run chats (FORK.md, BAD-848). A fresh-session automation opens a
// new chat tab every run and nothing closed it, so the tabs of runs from days ago piled up. This is
// the rule that says which run's chat closes and why. Pure: facts in, verdict out, no I/O.
import {
  forkAutomationChatDeliveryLine,
  type ForkAutomationChatDelivery
} from './automation-busy-chat'
import { readForkSetting, wholeForkSetting } from './bot-chat-auto-close'
import { forkAgentQueuedLine, type ForkAgentQueueEntry } from './agent-queue'

export type ForkAutomationRunAutoCloseSettings = {
  /** Fork (BAD-848): close a finished automation run's chat tab by itself after a grace, with its history kept; unset is on. */
  forkAutomationRunAutoClose?: boolean
  /** Fork (BAD-848): minutes a finished automation run's chat stays open after the run ended; unset is 60. */
  forkAutomationRunAutoCloseGraceMinutes?: number
}

export const FORK_AUTOMATION_RUN_AUTO_CLOSE_DEFAULT_GRACE_MINUTES = 60
export const FORK_AUTOMATION_RUN_AUTO_CLOSE_GRACE_CHOICES: readonly number[] = [
  5, 15, 30, 60, 240, 1440
]
/** A message sent this long after the run ended is someone else's, not the run's. */
export const FORK_AUTOMATION_RUN_TURN_SLACK_MS = 30_000

export function forkAutomationRunAutoCloseEnabled(settings: unknown): boolean {
  return readForkSetting(settings, 'forkAutomationRunAutoClose') !== false
}

export function forkAutomationRunAutoCloseGraceMs(settings: unknown): number {
  return (
    wholeForkSetting(
      readForkSetting(settings, 'forkAutomationRunAutoCloseGraceMinutes'),
      7 * 24 * 60,
      FORK_AUTOMATION_RUN_AUTO_CLOSE_DEFAULT_GRACE_MINUTES
    ) * 60_000
  )
}

/** What the host knows of one run's chat. Times are epoch ms. */
export type ForkAutomationRunCloseFacts = {
  /** The run's status is final. */
  finished: boolean
  /** The automation reuses one chat every run. */
  reuseSession: boolean
  /** The chat is a bot's Home Chat. */
  homeChat: boolean
  /** Another run names the same chat. */
  sharedChat: boolean
  /** The chat's saved record; null when this host has none. */
  chat: {
    createdAt: number
    tabOpen: boolean
    lastTurn?: { state: 'open' | 'settled'; at: number }
  } | null
  runCreatedAt: number
  /** When the run ended: its output's capture time, else its dispatch time. */
  endedAt: number
  /** endedAt is the output's capture time, so a later turn can be told from the run's own. */
  endKnown: boolean
  pinned: boolean
  /** Orca closed it before and someone opened it again. */
  reopened: boolean
  /** Its agent is in a turn or waiting on a person; null when that cannot be read. */
  working: boolean | null
  /** Someone sent the chat a message after the run ended (a turn the agent started itself, woken by
   *  a background task, is not one); null when the journal cannot be read. */
  sentAfterEnd: boolean | null
}

export type ForkAutomationRunKeepReason =
  | 'running'
  | 'reuse-session'
  | 'home'
  | 'shared-chat'
  | 'no-chat'
  | 'person-chat'
  | 'already-closed'
  | 'pinned'
  | 'reopened'
  | 'working'
  | 'unreadable'
  | 'typed'
  | 'grace'

/** The sweep's last decision on a run's chat tab, shown by `orca automations runs`. */
export type ForkAutomationRunTabClose = {
  outcome: 'kept' | 'closed' | 'failed'
  keep?: ForkAutomationRunKeepReason
  error?: string
  at: number
}

export function formatForkAutomationRunTabClose(decision: ForkAutomationRunTabClose): string {
  if (decision.outcome === 'closed') {
    return 'tab closed by Orca'
  }
  if (decision.outcome === 'failed') {
    return `tab close failed: ${decision.error ?? 'unknown'}`
  }
  return decision.keep === 'already-closed'
    ? 'tab closed'
    : `tab kept: ${decision.keep ?? 'unknown'}`
}

/** The fork's lines on a listed run: its tab's close decision and (BAD-1523) its chat's queued start. */
export function forkAutomationRunNotes(run: {
  forkTabClose?: ForkAutomationRunTabClose
  forkLaunchQueued?: ForkAgentQueueEntry
  forkChatDelivery?: ForkAutomationChatDelivery
}): string[] {
  return [
    // BAD-1826: how its reused chat took the prompt.
    ...(run.forkChatDelivery ? [forkAutomationChatDeliveryLine(run.forkChatDelivery)] : []),
    ...(run.forkTabClose ? [formatForkAutomationRunTabClose(run.forkTabClose)] : []),
    ...(run.forkLaunchQueued ? [`chat start: ${forkAgentQueuedLine(run.forkLaunchQueued)}`] : [])
  ]
}

export type ForkAutomationRunVerdict =
  | { close: true }
  | { close: false; keep: ForkAutomationRunKeepReason }

export function forkAutomationRunCloseVerdict(
  facts: ForkAutomationRunCloseFacts,
  times: { now: number; graceMs: number }
): ForkAutomationRunVerdict {
  const keep = (reason: ForkAutomationRunKeepReason): ForkAutomationRunVerdict => ({
    close: false,
    keep: reason
  })
  if (!facts.finished) {
    return keep('running')
  }
  if (facts.reuseSession) {
    return keep('reuse-session')
  }
  if (facts.homeChat) {
    return keep('home')
  }
  if (facts.sharedChat) {
    return keep('shared-chat')
  }
  const { chat } = facts
  if (!chat) {
    return keep('no-chat')
  }
  // A chat older than the run is one the run was sent into, not one it opened.
  if (chat.createdAt < facts.runCreatedAt) {
    return keep('person-chat')
  }
  if (!chat.tabOpen) {
    return keep('already-closed')
  }
  if (facts.pinned) {
    return keep('pinned')
  }
  if (facts.reopened) {
    return keep('reopened')
  }
  if (chat.lastTurn?.state === 'open' || facts.working === true) {
    return keep('working')
  }
  if (facts.working === null || (facts.endKnown && facts.sentAfterEnd === null)) {
    return keep('unreadable')
  }
  // With no end time, any turn may be someone else's.
  if (facts.endKnown ? facts.sentAfterEnd : chat.lastTurn !== undefined) {
    return keep('typed')
  }
  return times.now - facts.endedAt >= times.graceMs ? { close: true } : keep('grace')
}
