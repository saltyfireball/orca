// Worker archive (FORK.md, BAD-1303): this machine tells each paired server its bot homes, so the
// server's `worktree ps`, timer pass and cleanup name the bot of a workspace whose cross-store
// parent is one of them. Sent from the archive timer when a server has not had the current list
// in this run; never blocks the tick. A server that failed (offline, or a build without the method)
// is asked again a few minutes later.
import type { ForkRuntimeParts } from '../runtime-parts'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  FORK_BOT_HOMES_CLAIMED_TEXT,
  FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
  type ForkBotHomesRefusal,
  type ForkPairedBotHomes
} from '../../../shared/fork/worker-archive'
import { readStoreInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { boundedForkPairedCall } from '../paired-server-call/paired-server-call'
import { localBotHomes } from './worker-archive-parent-bot'

const CALL_MS = 10_000
/** A server that did not answer is asked again after this. */
const RETRY_MS = 5 * 60_000

type StoreRuntime = {
  parts: { host?: Partial<ForkRuntimeParts<{ host: 'requireStore' }>['parts']['host']> }
}

type AnnounceRuntime = ForkRuntimeParts<{ orchestration: 'callOrchestrationWorkerServer' }> &
  StoreRuntime

/** Per server id: the list it last took, or when it last failed. */
const sent = new Map<string, { list: string } | { failedAt: number }>()
let running = false
/** BAD-1375: per server id, the announce it refused because another device holds the claim. */
const refusals = new Map<string, ForkBotHomesRefusal>()

/** The refusals this computer got, for `fork.workerCleanup.status`; empty when every server took the list. */
export function readForkBotHomesRefusals(): ForkBotHomesRefusal[] {
  return [...refusals.values()]
}

export function isBotHomesRefusalText(text: string): boolean {
  return text.includes(FORK_BOT_HOMES_CLAIMED_TEXT)
}

/** A server named a claim it holds (or took the list again): keep it for status and warn once. */
export function noteForkBotHomesRefusal(
  serverId: string,
  server: string,
  message: string | undefined,
  nowMs = Date.now()
): void {
  if (message === undefined) {
    refusals.delete(serverId)
    return
  }
  if (!refusals.has(serverId)) {
    console.warn(`[worker-archive] ${server} refused this computer's bot homes: ${message}`)
  }
  refusals.set(serverId, { server, message, atMs: nowMs })
}

export function resetForkBotHomesAnnounceState(): void {
  sent.clear()
  refusals.clear()
}

/** This machine's bot homes, or null when its installation id cannot be read. */
export async function readLocalBotHomes(runtime: StoreRuntime): Promise<ForkPairedBotHomes | null> {
  try {
    return localBotHomes(
      runtime.parts.host?.requireStore?.(),
      await readStoreInstallationId(null, getCanonicalUserDataPath())
    )
  } catch {
    return null
  }
}

export function announceForkBotHomes(runtime: AnnounceRuntime, nowMs = Date.now()): void {
  if (running) {
    return
  }
  running = true
  void announce(runtime, nowMs).finally(() => {
    running = false
  })
}

async function announce(runtime: AnnounceRuntime, nowMs: number): Promise<void> {
  try {
    const homes = await readLocalBotHomes(runtime)
    if (!homes) {
      return
    }
    const list = JSON.stringify(homes)
    const call = boundedForkPairedCall((id, method, params, timeoutMs) =>
      runtime.parts.orchestration.callOrchestrationWorkerServer(id, method, params, timeoutMs)
    )
    const environments = await listEnvironments(getAppEnvironment().getPath('userData'))
    await Promise.all(
      environments.map(async ({ id, name }) => {
        const last = sent.get(id)
        if (last && ('list' in last ? last.list === list : nowMs - last.failedAt < RETRY_MS)) {
          return
        }
        try {
          await call(id, FORK_WORKER_CLEANUP_BOT_HOMES_METHOD, homes, CALL_MS)
          sent.set(id, { list })
          noteForkBotHomesRefusal(id, name, undefined)
        } catch (error) {
          sent.set(id, { failedAt: nowMs })
          const text = error instanceof Error ? error.message : String(error)
          if (isBotHomesRefusalText(text)) {
            noteForkBotHomesRefusal(id, name, text, nowMs)
          }
        }
      })
    )
  } catch {
    // Nothing to tell, or no paired servers to read: the next tick tries again.
  }
}
