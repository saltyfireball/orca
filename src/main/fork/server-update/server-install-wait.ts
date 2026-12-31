// BAD-1211: an install from outside the app (dotfiles orca-server, which the dev lane runs) replaces
// the server's install and restarts its service with no word to the server, cutting every running
// turn. `orca servers install-wait` asks this server first, step by step, until no turn runs or its
// wait runs out; each step but `check` lands in the trace (server_update_install) with the busy
// chats at that moment. Keep electron out of this file.
//
// BAD-1261: a busy server never had such a moment, so its installs waited for ever. Only a turn the
// restart would cut holds the install (a chat chat survive carries over is let through), and once
// installs have been held off for the cap (forkServerUpdateInstallCapMinutes) only a cut chat inside
// a tool call holds it: the install goes at the first moment none is.
import type { CrashReportBreadcrumbData } from '../../../shared/crash-reporting/crash-reporting'
import type {
  ForkServerInstallWaitChat,
  ForkServerInstallWaitResult,
  ForkServerInstallWaitStep
} from '../../../shared/fork/server-update-wire'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { FORK_SCHEDULE_UPDATE_HOLD_MS } from '../chat-schedules/schedule-holds'
import type { BusyChat } from '../restart-guard/busy-chats'

export const SERVER_UPDATE_INSTALL_TRACE = 'server_update_install'
const TRACE_LIST_MAX = 20
const MINUTE_MS = 60_000

/** BAD-2314: a chat doing nothing but keeping a schedule holds an install for a bounded time. */
function atWorkOrScheduled(chat: BusyChat, heldMs: number): boolean {
  return (
    chat.activity.kind === 'turn' ||
    chat.activity.kind === 'children' ||
    heldMs < FORK_SCHEDULE_UPDATE_HOLD_MS
  )
}

/** A hold no install-wait has asked about for this long is over (the lane asks every half hour). */
const MIN_STALE_MS = 60 * MINUTE_MS

/** Chats at work on this server: those its restart would cut, and those chat survive keeps. */
export type InstallWaitTurns = { cut: BusyChat[]; kept: BusyChat[] }

/** When this server began holding outside installs off, kept across install-wait calls. */
export type InstallDeferral = { since: number | null; lastAsked: number | null }

export function createInstallDeferral(): InstallDeferral {
  return { since: null, lastAsked: null }
}

function activityOf(chat: BusyChat): string {
  if (chat.activity.kind === 'turn') {
    return chat.activity.toolName ? `turn:${chat.activity.toolName}` : 'turn'
  }
  return chat.activity.kind
}

function wireChat(chat: BusyChat): ForkServerInstallWaitChat {
  return {
    sessionId: chat.sessionId,
    name: chat.name,
    workspace: chat.workspace,
    activity: activityOf(chat)
  }
}

function listed(chats: readonly ForkServerInstallWaitChat[]): string {
  return chats
    .slice(0, TRACE_LIST_MAX)
    .map((chat) => chat.sessionId)
    .join(',')
}

function traceData(
  step: ForkServerInstallWaitStep,
  source: string | undefined,
  result: Required<ForkServerInstallWaitResult>,
  kept: readonly ForkServerInstallWaitChat[]
): CrashReportBreadcrumbData {
  const chats = result.chats.slice(0, TRACE_LIST_MAX)
  return {
    step,
    source: source ?? null,
    busy: result.busy,
    sessions: listed(result.chats),
    workspaces: chats.map((chat) => chat.workspace).join(','),
    activities: chats.map((chat) => chat.activity).join(','),
    kept: result.kept,
    kept_sessions: listed(kept),
    deferred_minutes: result.deferredMinutes,
    cap_minutes: result.capMinutes,
    capped: result.capped,
    passed: result.passed.length,
    passed_sessions: listed(result.passed)
  }
}

function recordInstallStep(data: CrashReportBreadcrumbData): void {
  recordDurableCrashBreadcrumb(SERVER_UPDATE_INSTALL_TRACE, data)
  console.info(`[server-update] ${SERVER_UPDATE_INSTALL_TRACE} ${JSON.stringify(data)}`)
}

/** Advances the hold clock for one step; returns how long installs have been held off. */
function holdFor(deferral: InstallDeferral, now: number, held: boolean, capMs: number): number {
  if (deferral.lastAsked !== null && now - deferral.lastAsked > Math.max(capMs, MIN_STALE_MS)) {
    deferral.since = null
  }
  deferral.lastAsked = now
  if (held && deferral.since === null) {
    deferral.since = now
  }
  return deferral.since === null ? 0 : now - deferral.since
}

export async function forkServerInstallWaitStep(
  request: { step: ForkServerInstallWaitStep; source?: string },
  deps: {
    turns: () => InstallWaitTurns
    /** Whether the chat has a tool call running now; asked only past the cap. */
    inToolCall: (sessionId: string) => Promise<boolean>
    waitMinutes: number
    capMinutes: number
    deferral: InstallDeferral
    now: () => number
    record?: (data: CrashReportBreadcrumbData) => void
  }
): Promise<Required<ForkServerInstallWaitResult>> {
  const { cut, kept } = deps.turns()
  const capMs = deps.capMinutes * MINUTE_MS
  const heldMs = holdFor(deps.deferral, deps.now(), cut.length > 0, capMs)
  const capped = capMs > 0 && cut.length > 0 && heldMs >= capMs
  const holding: BusyChat[] = []
  const passed: BusyChat[] = []
  for (const chat of cut) {
    const holds = capped
      ? chat.activity.kind === 'turn' && (await deps.inToolCall(chat.sessionId))
      : atWorkOrScheduled(chat, heldMs)
    ;(holds ? holding : passed).push(chat)
  }
  const result = {
    busy: holding.length,
    chats: holding.map(wireChat),
    waitMinutes: deps.waitMinutes,
    kept: kept.length,
    deferredMinutes: Math.floor(heldMs / MINUTE_MS),
    capMinutes: deps.capMinutes,
    capped,
    passed: passed.map(wireChat)
  }
  if (request.step === 'go' && holding.length === 0) {
    // The install goes now; the next one starts a hold of its own.
    deps.deferral.since = null
  }
  if (request.step !== 'check') {
    ;(deps.record ?? recordInstallStep)(
      traceData(request.step, request.source, result, kept.map(wireChat))
    )
  }
  return result
}
