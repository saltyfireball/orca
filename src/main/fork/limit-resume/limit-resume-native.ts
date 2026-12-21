// Limit resume (FORK.md, SLRM-2309) for native chats. Stock Orca already parks a native Claude or
// Codex chat cut by a usage limit and continues it at the reset (`StructuredAgentSessionUsageLimit
// Continue`), behind a toggle that is off by default. The fork turns it on with
// `forkLimitResume`, caps its chain at `forkLimitResumeMaxTries`, and holds it while the chat's
// message box has text. The three hooks below are what the stock files call. Keep electron out.
import { isForkPauseAllEngaged } from '../pause-all/pause-all-state'
import { isForkAgentGuardHeld } from '../agent-guards/agent-guards-holds'
import {
  limitResumeNativeContinueOn,
  readLimitResumeSettings,
  type LimitResumeEntry,
  type LimitResumeSettingsSource
} from '../../../shared/fork/limit-resume'
import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  readSavedUsageLimitCut,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  type HostUsageLimitCut
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { JournalSqlDatabase } from '../../native-chat/agent-session-journal/database/journal-sql-database'
import { forkBoundaryCompactionTyped } from '../boundary-compaction/boundary-compaction-typed'
import type { IdleRecoveryChatPort } from '../idle-recovery/idle-recovery-ports'
import type { ForkLimitsActionOutcome } from '../../../shared/fork/limit-resume-wire'
import type { LimitCarryOnCut } from './limit-carry-on'

let readSettings: () => LimitResumeSettingsSource = () => null

/** The service hands the hooks this process's settings at start-up. */
export function setForkLimitResumeSettingsReader(read: () => LimitResumeSettingsSource): void {
  readSettings = read
}

type LimitCutObserver = (sessionId: string, cut: LimitCarryOnCut | null) => void
let cutObserver: LimitCutObserver | null = null

/** BAD-1059: the carry-on service hears each open chat's cut (null: none) on every stock pass. */
export function setForkLimitCutObserver(observer: LimitCutObserver | null): void {
  cutObserver = observer
}

/** Hook: the stock sweep calls this with each open chat's cut as its journal reads. It hands the
 *  cut back, so the sweep's own note of it reads the same value on the same line. */
export function forkUsageLimitCutSeen<T extends Parameters<LimitCutObserver>[1]>(
  sessionId: string,
  cut: T
): T {
  cutObserver?.(sessionId, cut)
  return cut
}

/** Hook: `runtime-structured-agent-host.ts` reads this instead of the stock toggle alone. */
export const forkUsageLimitAutoContinueOn = limitResumeNativeContinueOn

/** Hook: the most automatic continues in a row; never more than stock counts. */
export function forkUsageLimitChainLimit(): number {
  return Math.min(
    readLimitResumeSettings(readSettings()).maxTries,
    USAGE_LIMIT_CONTINUE_CHAIN_LIMIT
  )
}

/** Hook: a chat whose message box holds text waits, but only `forkLimitResumeHoldMaxMinutes` past
 *  the reset (`overdueMs`), so a forgotten draft cannot park the chat for good (BAD-707). It is
 *  asked again each pass. A chat an agent guard paused (SLRM-2385) waits too, until a person
 *  resumes it. */
export function forkUsageLimitHeld(sessionId: string, overdueMs = 0): boolean {
  // Pause all (BAD-685, FORK.md): every parked chat waits, and is asked again each pass.
  if (isForkAgentGuardHeld(sessionId) || isForkPauseAllEngaged()) {
    return true
  }
  const settings = readLimitResumeSettings(readSettings())
  return (
    settings.enabled &&
    settings.holdWhileTyping &&
    overdueMs < settings.holdMaxMinutes * 60_000 &&
    forkBoundaryCompactionTyped(sessionId) === true
  )
}

export type LimitResumeNativeHost = {
  deps: {
    journalDatabase: JournalSqlDatabase
    store: {
      listVisibleSessionIds: () => readonly string[]
      /** Tabless chats nobody closed (bot and worker chats): the stock sweep continues them too. */
      listBackgroundSessionIds: () => readonly string[]
      getRecord: (
        sessionId: string
      ) => { provider: string; conversationName?: string | null } | null
    }
  }
  usageLimitContinue: {
    readState: (
      sessionId: string,
      cut: HostUsageLimitCut | null
    ) => AgentSessionStatusSummary['usageLimitContinue']
    cancel: (input: { sessionId: string; turnItemId: string; resetsAt: number }) => Promise<void>
  }
}

export type LimitResumeChatRow = { paneKey: string; worktreeId: string | null; title: string }

const STATE: Record<string, LimitResumeEntry['state'] | undefined> = {
  scheduled: 'parked',
  cancelled: 'cancelled',
  failed: 'exhausted'
}

type NativeContinue = {
  cut: HostUsageLimitCut
  published: NonNullable<AgentSessionStatusSummary['usageLimitContinue']>
}

/** BAD-1366: a chat's continue as the stock sweep judges it, read from its saved journal as
 *  `orca bot chats` reads it (limit-stop-read.ts), so a chat never loaded since start-up, which
 *  has published no status, is read too. Null when it stopped on no limit or has no schedule. */
async function readNativeContinue(
  host: LimitResumeNativeHost,
  sessionId: string
): Promise<NativeContinue | null> {
  const cut = await readSavedUsageLimitCut(host.deps.journalDatabase, sessionId).catch(() => null)
  const published = cut ? host.usageLimitContinue.readState(sessionId, cut) : undefined
  return cut && published ? { cut, published } : null
}

/** Every chat the stock sweep looks at: those with a tab and the tabless ones nobody closed. */
function openChats(host: LimitResumeNativeHost): string[] {
  const { store } = host.deps
  return [...new Set([...store.listVisibleSessionIds(), ...store.listBackgroundSessionIds()])]
}

/** The native chats the stock continue has parked, as `orca limits list` shows them. */
export async function limitResumeNativeEntries(
  host: LimitResumeNativeHost | null,
  rows: ReadonlyMap<string, LimitResumeChatRow>
): Promise<LimitResumeEntry[]> {
  if (!host) {
    return []
  }
  const read = await Promise.all(
    openChats(host).map(async (sessionId) => ({
      sessionId,
      found: await readNativeContinue(host, sessionId)
    }))
  )
  const entries: LimitResumeEntry[] = []
  for (const { sessionId, found } of read) {
    const state = found ? STATE[found.published.state] : undefined
    const record = host.deps.store.getRecord(sessionId)
    if (!found || !state || !record) {
      continue
    }
    const scheduled = found.published
    const row = rows.get(sessionId)
    entries.push({
      id: `chat:${sessionId}`,
      kind: 'chat',
      paneKey: row?.paneKey ?? `chat:${sessionId}`,
      sessionId,
      worktreeId: row?.worktreeId ?? null,
      agent: record.provider,
      title: row?.title ?? record.conversationName ?? '',
      resetsAt: scheduled.resetsAt,
      resumeAt: scheduled.retryAt ?? scheduled.continueAt ?? scheduled.resetsAt,
      tries: 0,
      maxTries: forkUsageLimitChainLimit(),
      state,
      line: ''
    })
  }
  return entries
}

/** `orca limits cancel` for a native chat: the stock "Don't continue", for the very cut the stock
 *  sweep holds (its saved turn and reset). True once the chat reads cancelled. */
export async function cancelLimitResumeNative(
  host: LimitResumeNativeHost | null,
  sessionId: string
): Promise<boolean> {
  const found = host ? await readNativeContinue(host, sessionId) : null
  if (!host || !found) {
    return false
  }
  if (found.published.state === 'scheduled') {
    await host.usageLimitContinue.cancel({
      sessionId,
      turnItemId: found.cut.turnItemId,
      resetsAt: found.cut.resetsAt ?? found.published.resetsAt
    })
  }
  return (await readNativeContinue(host, sessionId))?.published.state !== 'scheduled'
}

/** `orca limits resume-now` for a native chat: the stock continue message, sent now as a queued
 *  message so a chat that got busy holds it instead of being steered. */
export async function resumeLimitResumeNativeNow(
  port: IdleRecoveryChatPort,
  sessionId: string
): Promise<ForkLimitsActionOutcome> {
  const facts = port.read(sessionId)
  if (!facts || facts.inTurn) {
    return 'refused'
  }
  if (forkUsageLimitHeld(sessionId)) {
    return 'refused'
  }
  const outcome = await port.send(sessionId, NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE, facts.fence)
  return outcome === 'queued' ? 'sent' : outcome
}
