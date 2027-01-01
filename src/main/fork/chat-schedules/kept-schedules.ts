// BAD-2360: a Claude chat kept over a quit can be stopped by the background service's idle stop while
// Orca is closed. Orca saves the chat's schedules when it lets the agent go; the chat's next open
// writes BAD-2314's line if the agent is gone, or hands them back to the agent it reattaches.
import { createHash } from 'node:crypto'
import { readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  agentSessionRunPlacement,
  type AgentSessionRunPlacement
} from '#shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-store'
import type { StructuredAgentSessionHostDeps } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { RELAY_DETACHED_CAP_MS } from '../../daemon/provider-relay/provider-relay-detached-cap'
import { providerRelayRunLiveness } from '../../provider-relay/app-provider-relays'
import { providerRelayInstanceClient } from '../../provider-relay/provider-relay-instance-signals'
import { lookupProviderRelayInstance } from '../../provider-relay/provider-relay-launch-inventory'
import { providerRelayRoute } from '../../provider-relay/provider-relay-route'
import { writeForkSecureJson } from '../secure-write/fork-secure-write'
import { appendLostScheduleLine } from './lost-schedule-note'
import type { ForkPendingSchedule } from './pending-schedule'

const FOLDER = 'fork-kept-schedules'
const EXIT_WAIT_MS = 1_500

type KeptSchedules = {
  v: 1
  sessionId: string
  relayId: string
  fence: number
  quitAt: number
  /** The idle stop's quiet time at the quit; null when it is off. */
  idleStopMs: number | null
  schedules: ForkPendingSchedule[]
}

type Deps = Pick<StructuredAgentSessionHostDeps, 'logger' | 'now'> & {
  journalDatabase: { stateDirectory?: string }
  store?: { getConversation: (sessionId: string) => unknown }
}

/** Read at a kept chat's open, for the agent its reattach publishes. */
const reattaching = new Map<string, { path: string; mark: KeptSchedules }>()
let files: Promise<unknown> = Promise.resolve()

const inTurn = <T>(step: () => Promise<T>): Promise<T> => {
  const done = files.then(step, step)
  files = done.catch(() => {})
  return done
}

function markPath(deps: Deps, sessionId: string): string | null {
  const { stateDirectory } = deps.journalDatabase
  const name = createHash('sha256').update(sessionId).digest('hex').slice(0, 32)
  return stateDirectory ? join(stateDirectory, FOLDER, `${name}.json`) : null
}

async function readMark(path: string): Promise<KeptSchedules | null> {
  try {
    const mark = JSON.parse(await readFile(path, 'utf8'))
    return mark?.v === 1 && Array.isArray(mark.schedules) ? mark : null
  } catch {
    return null
  }
}

/** A deleted chat is never opened again, so its file goes with the next quit's writes. */
async function dropDeletedChats(deps: Deps, folder: string): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) {
    const mark = await readMark(join(folder, name))
    if (mark && deps.store && !deps.store.getConversation(mark.sessionId)) {
      await rm(join(folder, name), { force: true })
    }
  }
}

/** Orca quit and left this chat's agent running: what it has scheduled, for the next open. */
export async function forkSaveKeptSchedules(
  deps: Deps,
  record: Pick<AgentSessionConversationView, 'sessionId' | 'lastRunPlacement'> | null,
  fence: number,
  schedules: ForkPendingSchedule[]
): Promise<void> {
  const path = record && markPath(deps, record.sessionId)
  const run = record && agentSessionRunPlacement(record)
  if (!path || run?.kind !== 'relayed') {
    return
  }
  const { sessionId } = record
  try {
    await inTurn(async () => {
      await dropDeletedChats(deps, join(path, '..'))
      if (!schedules.length) {
        await rm(path, { force: true })
        return
      }
      const mark: KeptSchedules = {
        v: 1,
        sessionId,
        relayId: run.relayId,
        fence,
        quitAt: (deps.now ?? Date.now)(),
        idleStopMs: providerRelayRoute()?.idleStopMs() ?? null,
        schedules
      }
      await writeForkSecureJson(path, mark)
    })
  } catch (error) {
    deps.logger.warn('saving the schedules of a kept agent failed', {
      scope: 'fork-kept-schedules',
      sessionId,
      error
    })
  }
}

async function readExit(run: Extract<AgentSessionRunPlacement, { kind: 'relayed' }>) {
  const route = providerRelayRoute()
  const { instance } = run.daemon
  const client = route && (await providerRelayInstanceClient(route.all, instance, EXIT_WAIT_MS))
  const listed = client
    ? await lookupProviderRelayInstance(client, instance, run.relayId, false, true).catch(
        () => null
      )
    : null
  return listed?.info?.exit ?? null
}

/** A one-time schedule due before the agent ended has fired: it was not lost. */
function lostFrom(
  mark: KeptSchedules,
  exit: Awaited<ReturnType<typeof readExit>>,
  now: number
): ForkPendingSchedule[] {
  const idleAt = mark.idleStopMs === null ? now : Math.min(now, mark.quitAt + mark.idleStopMs)
  const endedAt = exit?.capStopped ? Math.min(now, mark.quitAt + RELAY_DETACHED_CAP_MS) : idleAt
  return mark.schedules.filter(({ dueAt }) => dueAt === null || dueAt > endedAt)
}

/** The chat opened, or its kept agent proved gone: the line is written once, then the file goes. */
export async function forkSettleKeptSchedules(
  deps: Deps,
  record: AgentSessionConversationView,
  journal: Pick<AgentSessionJournal, 'appendItem'>
): Promise<void> {
  const { sessionId } = record
  const run = agentSessionRunPlacement(record)
  // Any other run left no file to settle, so its open reads nothing from disk.
  const path = run?.kind === 'relayed' ? markPath(deps, sessionId) : null
  const mark = path && (await inTurn(() => readMark(path)))
  if (run?.kind !== 'relayed' || !path || !mark) {
    return
  }
  try {
    if (run.relayId === mark.relayId) {
      if ((await providerRelayRunLiveness(record, { observe: true })) !== 'gone') {
        reattaching.set(sessionId, { path, mark })
        return
      }
      const exit = await readExit(run)
      const schedules = lostFrom(mark, exit, (deps.now ?? Date.now)())
      if (schedules.length) {
        await appendLostScheduleLine(journal, {
          sessionId,
          agentFence: mark.fence,
          fence: Math.max(mark.fence, record.currentFence),
          ended: exit?.idleStopped
            ? "Orca stopped this chat's agent while the chat was idle"
            : "This chat's agent was stopped while Orca was closed",
          schedules
        })
      }
    }
    reattaching.delete(sessionId)
    await inTurn(() => rm(path, { force: true }))
  } catch (error) {
    deps.logger.warn('noting a schedule that ended while Orca was closed failed', {
      scope: 'fork-kept-schedules',
      sessionId,
      error
    })
  }
}

/** The reattached agent still holds these, so this app knows them again and the file is spent. */
export function forkTakeKeptSchedules(sessionId: string): ForkPendingSchedule[] {
  const kept = reattaching.get(sessionId)
  if (!kept) {
    return []
  }
  reattaching.delete(sessionId)
  void inTurn(() => rm(kept.path, { force: true })).catch(() => {})
  return kept.mark.schedules
}
