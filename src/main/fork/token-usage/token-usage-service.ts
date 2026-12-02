// Token usage (FORK.md, BAD-1367): `fork.tokenUsage.machine` answers for this machine (its paired
// desktops call it), `fork.tokenUsage.report` asks this machine and every paired server, as pooled
// limits does, and adds them up. A worker this machine started on a server is counted under the
// bot and item this machine knows it by. The scan runs in a worker thread; main only waits for it.
// Keep electron out of this file (the headless server bundles it).
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import {
  FORK_TOKEN_USAGE_DEFAULT_TOP,
  FORK_TOKEN_USAGE_DEFAULT_WINDOWS,
  forkTokenWindowMs,
  type ForkTokenUsageMachineAnswer,
  type ForkTokenUsageMachineReply,
  type ForkTokenUsageReport
} from '../../../shared/fork/token-usage'
import {
  buildForkTokenUsageReport,
  type ForkTokenUsageMachineResult
} from '../../../shared/fork/token-usage-report'
import { parseForkTokenUsageReply } from '../../../shared/fork/token-usage-answer'
import type { TokenUsageFacts, RemoteDispatchOwner } from './token-usage-owners'
import type { TokenUsageScanRequest, TokenUsageScanValue } from './token-usage-worker-handler'

export type TokenUsageDeps = {
  scan: (body: Omit<TokenUsageScanRequest, 'id'>) => Promise<TokenUsageScanValue>
  facts: () => TokenUsageFacts
  /** Folders whose session logs are read. */
  roots: () => string[]
  cacheFile: string | null
  listEnvironments: () =>
    | readonly { id: string; name: string }[]
    | Promise<readonly { id: string; name: string }[]>
  callEnvironment: (
    environmentId: string,
    method: string,
    params: unknown,
    timeoutMs: number
  ) => Promise<unknown>
  now?: () => number
  /** How long a caller waits for this machine's scan; it goes on in the worker after that. */
  scanWaitMs?: number
}

/** A server waits this long for its own scan, under the desktop's probe timeout. */
export const TOKEN_USAGE_SCAN_WAIT_MS = 45_000
const PROBE_TIMEOUT_MS = 55_000
const PROBE_CONCURRENCY = 4
export const TOKEN_USAGE_LOCAL_NAME = 'this machine'

function windowsOf(labels: readonly string[] | undefined, now: number) {
  return (labels ?? FORK_TOKEN_USAGE_DEFAULT_WINDOWS).map((label) => ({
    label,
    sinceMs: now - (forkTokenWindowMs(label) ?? 0)
  }))
}

const READING = Symbol('reading')

async function scanHere(
  deps: TokenUsageDeps,
  labels: readonly string[] | undefined,
  remoteOwners: boolean
): Promise<TokenUsageScanValue | typeof READING> {
  const now = (deps.now ?? Date.now)()
  const scan = deps.scan({
    roots: deps.roots(),
    cacheFile: deps.cacheFile,
    windows: windowsOf(labels, now),
    now,
    facts: deps.facts(),
    remoteOwners
  })
  // A first read past the wait keeps going in the worker; the next ask is fast.
  scan.catch(() => undefined)
  return withTimeout<TokenUsageScanValue | typeof READING>(
    scan,
    deps.scanWaitMs ?? TOKEN_USAGE_SCAN_WAIT_MS,
    READING
  )
}

export async function readForkTokenUsageMachine(
  deps: TokenUsageDeps,
  params: { windows?: string[] }
): Promise<ForkTokenUsageMachineReply> {
  const value = await scanHere(deps, params.windows, false)
  return value === READING ? { now: (deps.now ?? Date.now)(), reading: true } : value.answer
}

function withOwners(
  answer: ForkTokenUsageMachineAnswer,
  owners: Record<string, RemoteDispatchOwner>
): ForkTokenUsageMachineAnswer {
  return {
    ...answer,
    windows: answer.windows.map((window) => ({
      ...window,
      rows: window.rows.map((row) => {
        const owner = row.dispatchId ? owners[row.dispatchId] : undefined
        if (!owner) {
          return row
        }
        const item = owner.item ?? row.item
        return { ...row, bot: owner.bot ?? row.bot, ...(item ? { item } : {}) }
      })
    }))
  }
}

async function probe(
  deps: TokenUsageDeps,
  environment: { id: string; name: string },
  labels: readonly string[] | undefined
): Promise<ForkTokenUsageMachineResult> {
  const name = environment.name.slice(0, 200)
  try {
    const reply = parseForkTokenUsageReply(
      await deps.callEnvironment(
        environment.id,
        'fork.tokenUsage.machine',
        labels ? { windows: labels } : {},
        PROBE_TIMEOUT_MS
      )
    )
    if (!reply) {
      return { machine: { name, status: 'unreachable' }, answer: null }
    }
    if ('reading' in reply) {
      return { machine: { name, status: 'reading' }, answer: null }
    }
    return { machine: { name, status: 'ok' }, answer: reply }
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    return {
      machine: { name, status: code === 'method_not_found' ? 'no-probe' : 'unreachable' },
      answer: null
    }
  }
}

export async function readForkTokenUsageReport(
  deps: TokenUsageDeps,
  params: { windows?: string[]; bot?: string; local?: boolean; top?: number }
): Promise<ForkTokenUsageReport> {
  const environments = params.local
    ? []
    : await Promise.resolve(deps.listEnvironments()).catch(() => [])
  const [local, remote] = await Promise.all([
    scanHere(deps, params.windows, true),
    mapWithConcurrency([...environments], PROBE_CONCURRENCY, (environment) =>
      probe(deps, environment, params.windows)
    )
  ])
  const owners = local === READING ? {} : (local.remoteOwners ?? {})
  const results: ForkTokenUsageMachineResult[] = [
    local === READING
      ? { machine: { name: TOKEN_USAGE_LOCAL_NAME, status: 'reading' }, answer: null }
      : { machine: { name: TOKEN_USAGE_LOCAL_NAME, status: 'ok' }, answer: local.answer },
    ...remote.map((result) =>
      result.answer ? { ...result, answer: withOwners(result.answer, owners) } : result
    )
  ]
  return buildForkTokenUsageReport({
    now: (deps.now ?? Date.now)(),
    labels: params.windows ?? [...FORK_TOKEN_USAGE_DEFAULT_WINDOWS],
    results,
    ...(params.bot ? { bot: params.bot } : {}),
    top: params.top ?? FORK_TOKEN_USAGE_DEFAULT_TOP
  })
}
