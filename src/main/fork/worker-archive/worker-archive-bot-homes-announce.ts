// Worker archive (FORK.md, BAD-1303): this machine tells each paired server its bot homes, so the
// server's `worktree ps`, timer pass and cleanup name the bot of a workspace whose cross-store
// parent is one of them. Sent from the archive timer when a server has not had the current list
// in this run; never blocks the tick. A server that failed (offline, or a build without the method)
// is asked again a few minutes later.
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  FORK_WORKER_CLEANUP_BOT_HOMES_METHOD,
  type ForkPairedBotHomes
} from '../../../shared/fork/worker-archive'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readStoreInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { boundedForkPairedCall } from '../paired-server-call/paired-server-call'
import { localBotHomes } from './worker-archive-parent-bot'

const CALL_MS = 10_000
/** A server that did not answer is asked again after this. */
const RETRY_MS = 5 * 60_000

type AnnounceRuntime = Pick<OrcaRuntimeService, 'callOrchestrationWorkerServer'> &
  Partial<Pick<OrcaRuntimeService, 'requireStore'>>

/** Per server id: the list it last took, or when it last failed. */
const sent = new Map<string, { list: string } | { failedAt: number }>()
let running = false

/** This machine's bot homes, or null when its installation id cannot be read. */
export async function readLocalBotHomes(
  runtime: Partial<Pick<OrcaRuntimeService, 'requireStore'>>
): Promise<ForkPairedBotHomes | null> {
  try {
    return localBotHomes(
      runtime.requireStore?.(),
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
      runtime.callOrchestrationWorkerServer(id, method, params, timeoutMs)
    )
    const environments = await listEnvironments(getAppEnvironment().getPath('userData'))
    await Promise.all(
      environments.map(async ({ id }) => {
        const last = sent.get(id)
        if (last && ('list' in last ? last.list === list : nowMs - last.failedAt < RETRY_MS)) {
          return
        }
        try {
          await call(id, FORK_WORKER_CLEANUP_BOT_HOMES_METHOD, homes, CALL_MS)
          sent.set(id, { list })
        } catch {
          sent.set(id, { failedAt: nowMs })
        }
      })
    )
  } catch {
    // Nothing to tell, or no paired servers to read: the next tick tries again.
  }
}
