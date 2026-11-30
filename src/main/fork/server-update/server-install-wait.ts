// BAD-1211: an install from outside the app (dotfiles orca-server, which the dev lane runs) replaces
// the server's install and restarts its service with no word to the server, cutting every running
// turn. `orca servers install-wait` asks this server first, step by step, until no turn runs or its
// wait runs out; each step but `check` lands in the trace (server_update_install) with the busy
// chats at that moment. Keep electron out of this file.
import type { CrashReportBreadcrumbData } from '../../../shared/crash-reporting/crash-reporting'
import type {
  ForkServerInstallWaitChat,
  ForkServerInstallWaitResult,
  ForkServerInstallWaitStep
} from '../../../shared/fork/server-update-wire'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import type { BusyChat } from '../restart-guard/busy-chats'

export const SERVER_UPDATE_INSTALL_TRACE = 'server_update_install'
const TRACE_LIST_MAX = 20

function activityOf(chat: BusyChat): string {
  if (chat.activity.kind === 'turn') {
    return chat.activity.toolName ? `turn:${chat.activity.toolName}` : 'turn'
  }
  return chat.activity.kind
}

function traceData(
  step: ForkServerInstallWaitStep,
  source: string | undefined,
  chats: readonly ForkServerInstallWaitChat[]
): CrashReportBreadcrumbData {
  const listed = chats.slice(0, TRACE_LIST_MAX)
  return {
    step,
    source: source ?? null,
    busy: chats.length,
    sessions: listed.map((chat) => chat.sessionId).join(','),
    workspaces: listed.map((chat) => chat.workspace).join(','),
    activities: listed.map((chat) => chat.activity).join(',')
  }
}

function recordInstallStep(data: CrashReportBreadcrumbData): void {
  recordDurableCrashBreadcrumb(SERVER_UPDATE_INSTALL_TRACE, data)
  console.info(`[server-update] ${SERVER_UPDATE_INSTALL_TRACE} ${JSON.stringify(data)}`)
}

export function forkServerInstallWaitStep(
  request: { step: ForkServerInstallWaitStep; source?: string },
  deps: {
    busyTurns: () => BusyChat[]
    waitMinutes: number
    record?: (data: CrashReportBreadcrumbData) => void
  }
): ForkServerInstallWaitResult {
  const chats = deps.busyTurns().map((chat) => ({
    sessionId: chat.sessionId,
    name: chat.name,
    workspace: chat.workspace,
    activity: activityOf(chat)
  }))
  if (request.step !== 'check') {
    ;(deps.record ?? recordInstallStep)(traceData(request.step, request.source, chats))
  }
  return { busy: chats.length, chats, waitMinutes: deps.waitMinutes }
}
