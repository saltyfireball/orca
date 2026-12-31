// Server updates (FORK.md, SLRM-2310): the updater wired to this process. Shared by the desktop
// and the headless server (orcad); keep electron out of this file.
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { pickForkReleaseVersion } from '../../../shared/fork/server-update'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { chatSurviveWillSurvive } from '../chat-survive/chat-survive-detach'
import { readChatJournalTail } from '../chat-journal-tail'
import { listBusyChats, listBusyChatsFor, type BusyChat } from '../restart-guard/busy-chats'
import { defaultForkFetch } from './server-update-fetch'
import { createInstallDeferral, type InstallWaitTurns } from './server-install-wait'
import { spawnForkDetached } from './server-update-restart'
import { createForkServerUpdater, type ForkServerUpdater } from './server-update-service'
import type { ForkRun } from './server-update-stage'

/**
 * The restart guard's own idea of busy (FORK.md "Restart guard"), less chats that only wait on a
 * question: a turn at work, or a live sub-agent or background command. Terminal agents live in
 * the terminal daemon, which a server restart does not stop, so they never count.
 */
export function listForkBusyTurns(): BusyChat[] {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return []
  }
  return listBusyChats(host.loadedSessionIds().map((id) => host.readStatusSummary(id))).filter(
    (chat) => chat.activity.kind !== 'question'
  )
}

/**
 * BAD-1261: the same chats split for an outside install, which restarts the service as a restart
 * does: a Claude chat chat survive would carry over is kept, not cut (the restart rule of
 * `listBusyChatsFor`, not the update rule BAD-1057 gave the app's own installer).
 */
export function listForkInstallTurns(): InstallWaitTurns {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return { cut: [], kept: [] }
  }
  const summaries = host.loadedSessionIds().map((id) => host.readStatusSummary(id))
  const atWork = (chat: BusyChat) => chat.activity.kind !== 'question' || !!chat.schedules?.length
  // BAD-2314: the restart ends a cut chat's schedules, so they hold it too.
  const cut = listBusyChatsFor(
    'restart',
    summaries,
    chatSurviveWillSurvive,
    undefined,
    host.reads.pendingSchedules
  ).filter(atWork)
  const cutIds = new Set(cut.map((chat) => chat.sessionId))
  const kept = listBusyChats(summaries).filter(
    (chat) => atWork(chat) && !cutIds.has(chat.sessionId)
  )
  return { cut, kept }
}

/** A tool call of the chat is running now (newest journal page). Unreadable counts as running. */
export async function forkChatInToolCall(sessionId: string): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return false
  }
  try {
    const { items } = await readChatJournalTail(host, sessionId)
    return items.some((item) => item.body.kind === 'tool-call' && item.body.state === 'running')
  } catch {
    return true
  }
}

/** One hold clock per server process: every outside install asks the same server. */
export const forkInstallDeferral = createInstallDeferral()

export function countForkBusyTurns(): number {
  return listForkBusyTurns().length
}

/** This process's release version (orcad's own version is a build string; see the picker). */
export function forkRunningReleaseVersion(
  hostVersion: string = getAppEnvironment().getVersion()
): string {
  return pickForkReleaseVersion(hostVersion, process.env.ORCA_APP_VERSION)
}

const run: ForkRun = async (program, args) => {
  const result = await runProcess({
    program,
    args,
    timeoutMs: 10 * 60_000,
    maxOutputBytes: 64 * 1024
  })
  return {
    code: result.timedOut ? null : result.code,
    out: `${result.stdout}${result.stderr}`
  }
}

let updater: ForkServerUpdater | null = null

export function liveForkServerUpdater(): ForkServerUpdater {
  updater ??= createForkServerUpdater({
    userDataPath: getCanonicalUserDataPath,
    version: () => getAppEnvironment().getVersion(),
    releaseVersion: () => forkRunningReleaseVersion(),
    platform: process.platform,
    arch: process.arch,
    homeDir: homedir(),
    configHome: process.env.XDG_CONFIG_HOME,
    uid: process.getuid?.() ?? null,
    busyTurns: countForkBusyTurns,
    fetch: defaultForkFetch,
    run,
    spawnDetached: spawnForkDetached,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    newId: () => randomUUID()
  })
  return updater
}
