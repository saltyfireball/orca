// Worker archive (FORK.md, BAD-669): the paired servers' part of a cleanup. Each server owns its
// own workspaces and archives them itself on its timer; a manual cleanup with includeRemote asks
// every server to run its own pass (fork.workerCleanup.run) and shows what each answered. A
// server that does not answer, or runs a build without the method, is listed as such.
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import {
  FORK_WORKER_CLEANUP_RUN_METHOD,
  FORK_WORKER_CLEANUP_SERVER_TIMEOUT_MS,
  type ForkPairedBotHomes,
  type ForkWorkerCleanupResult,
  type ForkWorkerCleanupRunParams
} from '../../../shared/fork/worker-archive'
import { parseForkWorkerCleanupResult } from '../../../shared/fork/worker-archive-parse'

const SERVER_CONCURRENCY = 4

export type WorkerArchiveRemoteDeps = {
  listEnvironments: () =>
    | readonly { id: string; name: string }[]
    | Promise<readonly { id: string; name: string }[]>
  callEnvironment: (
    environmentId: string,
    method: string,
    params: unknown,
    timeoutMs: number
  ) => Promise<unknown>
  /**
   * BAD-1031: the workspaces on a server that workers of `params.bot` made, started from this
   * machine. The server cannot name that bot itself, so they are sent along.
   */
  botWorktreesOn?: (environmentId: string) => readonly string[]
  /** BAD-1303: this machine's bot homes, so a server names workspaces nested under them. */
  botHomes?: ForkPairedBotHomes
}

/** BAD-1031: `environment` names one server, by its id or its name; absent means all. */
function pickEnvironments(
  environments: readonly { id: string; name: string }[],
  wanted: string | undefined
): { id: string; name: string }[] {
  if (wanted === undefined) {
    return [...environments]
  }
  const byId = environments.filter((entry) => entry.id === wanted)
  if (byId.length > 0) {
    return byId
  }
  const needle = wanted.trim().toLowerCase()
  const byName = environments.filter((entry) => entry.name.toLowerCase() === needle)
  return byName.length === 1 ? byName : []
}

function errorText(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'method_not_found'
  ) {
    return 'This server has no worker cleanup. Update it and try again.'
  }
  return error instanceof Error ? error.message : String(error)
}

export async function cleanUpPairedServers(
  deps: WorkerArchiveRemoteDeps,
  params: ForkWorkerCleanupRunParams
): Promise<ForkWorkerCleanupResult['servers']> {
  const listed = await Promise.resolve(deps.listEnvironments()).catch(() => [])
  const environments = pickEnvironments(listed, params.environment)
  if (params.environment !== undefined && environments.length === 0) {
    return [
      { name: params.environment, ok: false, error: 'No paired server has that name.', rows: [] }
    ]
  }
  const { environment: _one, ...forward } = params
  return mapWithConcurrency(environments, SERVER_CONCURRENCY, async (environment) => {
    const botWorktrees =
      params.bot !== undefined ? (deps.botWorktreesOn?.(environment.id) ?? []) : []
    try {
      const answer = await deps.callEnvironment(
        environment.id,
        FORK_WORKER_CLEANUP_RUN_METHOD,
        {
          ...forward,
          includeRemote: false,
          ...(botWorktrees.length > 0 ? { botWorktrees } : {}),
          ...(deps.botHomes ? { botHomes: deps.botHomes } : {})
        },
        FORK_WORKER_CLEANUP_SERVER_TIMEOUT_MS
      )
      const result = parseForkWorkerCleanupResult(answer)
      if (!result) {
        return {
          name: environment.name,
          environmentId: environment.id,
          ok: false,
          error: 'unreadable answer',
          rows: []
        }
      }
      return {
        name: environment.name,
        environmentId: environment.id,
        ok: true,
        rows: result.rows.map((row) => ({ ...row, server: environment.name })),
        ...(result.botHomesRefused ? { botHomesRefused: result.botHomesRefused } : {})
      }
    } catch (error) {
      return {
        name: environment.name,
        environmentId: environment.id,
        ok: false,
        error: errorText(error),
        rows: []
      }
    }
  })
}
