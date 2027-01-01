// SLRM-2103 (FORK.md "Usage ledger and cache-cold cue"): the main process's one ledger. A hook in
// Claude's structured event delivery feeds it live frames (transcript imports never pass there,
// so nothing is counted twice); the cache cue and the usage report read it.
import type { ClaudeStructuredSessionEvent } from '../../claude/structured/lifecycle/claude-structured-session-event'
import { longContextTurnTokens } from '../../claude-usage/claude-model-pricing'
import {
  forkUsageRetentionDays,
  type ForkCacheState,
  type ForkUsageLedgerSettings,
  type ForkUsageTokens
} from '../../../shared/fork/usage-ledger'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { startForkBackoffTimer } from '../fork-backoff-timer'
import { claudeUsageObservation } from './claude-usage-frames'
import { LedgerFileWriter, readLedgerFile } from './usage-ledger-file'
import { UsageLedger, type UsageChatMeta } from './usage-ledger'
import type { UsageLedgerData } from './usage-ledger-model'
import { cleanUsagePrices, usagePricer } from './usage-report'
import { chatSpend } from './row-spend'
import { codexChatUsageTotals } from './transcript-usage'

export type UsageLedgerServiceDeps = {
  filePath: string
  readSettings: () => ForkUsageLedgerSettings | undefined
  /** Name, workspace and dispatcher of a chat, read when it is first seen and after each turn. */
  chatMeta: (sessionId: string) => UsageChatMeta | undefined
  now?: () => number
}

/** Hourly after a prune that dropped rows, backing off to every 6 hours while nothing ages out. */
const PRUNE_EVERY_MS = 60 * 60_000
const PRUNE_MAX_MS = 6 * PRUNE_EVERY_MS
const CHANGE_PUSH_DELAY_MS = 500
/** Most chats sent to the window: the cue only matters for recent ones. */
const CACHE_STATES_SENT = 200

let ledger: UsageLedger | null = null
let service: UsageLedgerServiceDeps | null = null
let writer: LedgerFileWriter | null = null
let pushTimer: ReturnType<typeof setTimeout> | null = null
let stopPrune: (() => void) | null = null
const changeListeners = new Set<() => void>()
/** SLRM-2385: told when a counted chat starts or ends a turn (agent guards read spend there). */
export type ForkUsageLedgerTurnListener = (
  sessionId: string,
  /** `usage` (BAD-2219): the running turn's counted spend grew. */
  phase: 'start' | 'end' | 'usage'
) => void
const turnListeners = new Set<ForkUsageLedgerTurnListener>()

function notifyTurn(sessionId: string, phase: 'start' | 'end' | 'usage'): void {
  for (const listener of turnListeners) {
    try {
      listener(sessionId, phase)
    } catch (error) {
      console.warn('[fork-usage-ledger] A turn listener failed:', error)
    }
  }
}

export function onForkUsageLedgerTurn(listener: ForkUsageLedgerTurnListener): () => void {
  turnListeners.add(listener)
  return () => turnListeners.delete(listener)
}

function notifyCacheChanged(): void {
  if (pushTimer) {
    return
  }
  pushTimer = setTimeout(() => {
    pushTimer = null
    for (const listener of changeListeners) {
      listener()
    }
  }, CHANGE_PUSH_DELAY_MS)
  pushTimer.unref?.()
}

/** Returns whether any rows aged out. */
function prune(): boolean {
  if (!ledger?.prune(forkUsageRetentionDays(service?.readSettings()))) {
    return false
  }
  writer?.schedule()
  return true
}

/**
 * Prunes at once when the retention setting changes, so a lower one does not wait for the
 * backed-off prune timer (SLRM-2138). Safe before the ledger loads: prune then does nothing.
 */
export function watchForkUsageRetention(store: {
  onSettingsChanged: (listener: (updates: Partial<ForkUsageLedgerSettings>) => void) => unknown
}): void {
  store.onSettingsChanged((updates) => {
    if ('forkUsageRetentionDays' in updates) {
      prune()
    }
  })
}

/** Main-process start-up: load the saved ledger and start counting. Returns the quit flush. */
export function installForkUsageLedgerService(deps: UsageLedgerServiceDeps): () => void {
  service = deps
  const now = deps.now ?? Date.now
  ledger = new UsageLedger(
    {
      now,
      isLongContext: (model, call) => longContextTurnTokens(model, call) !== undefined
    },
    readLedgerFile(deps.filePath)
  )
  const current = ledger
  writer = new LedgerFileWriter(deps.filePath, () => current.snapshot())
  prune()
  stopPrune?.()
  stopPrune = startForkBackoffTimer({
    run: async () => prune(),
    baseMs: PRUNE_EVERY_MS,
    maxMs: PRUNE_MAX_MS,
    onError: (error) => console.warn('[fork-usage-ledger] Could not prune the usage ledger:', error)
  })
  return () => writer?.flush()
}

function refreshMeta(sessionId: string): void {
  try {
    const meta = service?.chatMeta(sessionId)
    if (meta) {
      ledger?.noteMeta(sessionId, meta)
    }
  } catch {
    // Names are a nicety; a host that is shutting down simply leaves the last ones.
  }
}

/** Hook (Claude structured event delivery): every event of every live Claude chat. */
export function forkUsageLedgerObserveClaudeEvent(event: ClaudeStructuredSessionEvent): void {
  if (!ledger) {
    return
  }
  try {
    if (event.type === 'ended') {
      if (ledger.noteEnded(event.sessionId)) {
        notifyCacheChanged()
      }
      return
    }
    if (event.type !== 'message') {
      return
    }
    if (event.startsTurn) {
      ledger.noteTurnStart(event.sessionId)
      notifyCacheChanged()
      notifyTurn(event.sessionId, 'start')
    }
    const observation = claudeUsageObservation(event.message)
    if (!observation) {
      return
    }
    const known = ledger.has(event.sessionId)
    const changed = ledger.observe(event.sessionId, observation)
    if (!known || observation.kind === 'turn-end') {
      refreshMeta(event.sessionId)
    }
    writer?.schedule()
    if (changed) {
      notifyCacheChanged()
    }
    if (observation.kind === 'turn-end') {
      notifyTurn(event.sessionId, 'end')
    } else if (observation.kind === 'call') {
      notifyTurn(event.sessionId, 'usage')
    }
  } catch (error) {
    // Counting must never disturb the chat itself.
    console.warn('[fork-usage-ledger] Could not record usage:', error)
  }
}

/** The most recently used chats' prompt caches, newest first, each with its spend (SLRM-2390). */
export function forkUsageLedgerCacheStates(): ForkCacheState[] {
  const current = ledger
  if (!current) {
    return []
  }
  const chats = current.snapshot().chats
  const pricer = usagePricer(cleanUsagePrices(service?.readSettings()?.forkUsagePrices))
  return current
    .cacheStates()
    .sort((left, right) => right.lastAt - left.lastAt)
    .slice(0, CACHE_STATES_SENT)
    .map((state) => {
      const chat = chats[state.sessionId]
      return chat ? { ...state, ...chatSpend(chat, pricer) } : state
    })
}

export function onForkUsageLedgerCacheChanged(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

/** Everything recorded, for the usage report; read-only. */
export function forkUsageLedgerData(): UsageLedgerData | null {
  return ledger?.snapshot() ?? null
}

/** Clear history: forget all recorded usage and save the empty ledger at once; answers once the
 *  empty ledger is on disk (BAD-1652: off the main thread). */
export async function forkUsageLedgerClear(): Promise<void> {
  if (!ledger) {
    return
  }
  ledger.clear()
  notifyCacheChanged()
  await writer?.saveNow()
}

export function forkUsageLedgerSettings(): ForkUsageLedgerSettings | undefined {
  return service?.readSettings()
}

/** BAD-679: counts one call read from a terminal agent's transcript under its pane key. */
export function forkUsageLedgerObserveTranscriptCall(
  paneKey: string,
  agent: string,
  call: Parameters<UsageLedger['observeTranscriptCall']>[2],
  counted?: ForkUsageTokens
): boolean {
  return recordExternal(() => ledger?.observeTranscriptCall(paneKey, agent, call, counted) ?? false)
}

/** BAD-679: counts tokens a terminal agent's transcript gained (Codex) under its pane key. */
export function forkUsageLedgerObserveTranscriptDelta(
  paneKey: string,
  agent: string,
  model: string | null,
  delta: ForkUsageTokens
): boolean {
  return recordExternal(() => ledger?.observeTranscriptDelta(paneKey, agent, model, delta) ?? false)
}

function recordExternal(add: () => boolean): boolean {
  try {
    const added = add()
    if (added) {
      writer?.schedule()
    }
    return added
  } catch (error) {
    // Counting must never disturb the agent itself.
    console.warn('[fork-usage-ledger] Could not record usage:', error)
    return false
  }
}

/** BAD-2109: counts what a prompt suggestion made for a chat spent as the chat's. */
export function forkUsageLedgerObserveSuggestion(
  sessionId: string,
  agent: string,
  model: string | null,
  delta: ForkUsageTokens
): void {
  if (recordExternal(() => ledger?.observeSuggestion(sessionId, agent, model, delta) ?? false)) {
    refreshMeta(sessionId)
    notifyCacheChanged()
  }
}

/**
 * BAD-679 hook (Codex chat journal): the thread's token usage frame. Its `total` is the running
 * total of the thread; the ledger adds only the growth, priced with the chat's model.
 */
export function forkUsageLedgerObserveCodexChatUsage(sessionId: string, params: unknown): void {
  const total = codexChatUsageTotals(params)
  if (!total || !ledger) {
    return
  }
  forkUsageLedgerObserveTotals(sessionId, 'codex', total)
  notifyTurn(sessionId, 'usage')
}

/** A chat's running totals; only their growth is added, priced with the chat's model. */
export function forkUsageLedgerObserveTotals(
  sessionId: string,
  agent: string,
  total: ForkUsageTokens
): void {
  const model = getStructuredAgentSessionHost()?.readStatusSummary(sessionId)?.model ?? null
  if (recordExternal(() => ledger?.observeCumulative(sessionId, agent, model, total) ?? false)) {
    refreshMeta(sessionId)
  }
}

/** BAD-2129: a new agent process counts its totals from zero again. */
export const forkUsageLedgerNewTotals = (sessionId: string): void => ledger?.forgetTotals(sessionId)

/** BAD-2129: an agent answered and named no tokens, so its spend shows as not counted. */
export function forkUsageLedgerObserveUncounted(sessionId: string, agent: string): void {
  if (recordExternal(() => ledger?.noteUncounted(sessionId, agent) ?? false)) {
    refreshMeta(sessionId)
  }
}
