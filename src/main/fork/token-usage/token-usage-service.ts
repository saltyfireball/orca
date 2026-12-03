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
  FORK_TOKEN_USAGE_ERROR_MAX,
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
  /** Why the last scan failed, when none has succeeded since; null when the last one did. */
  lastScanError?: () => string | null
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
type ScanFailure = { failed: string }
type ScanResult = TokenUsageScanValue | typeof READING | ScanFailure

function failure(error: unknown): ScanFailure {
  const text = error instanceof Error ? error.message : String(error)
  return { failed: text.slice(0, FORK_TOKEN_USAGE_ERROR_MAX) }
}

function isFailure(value: ScanResult): value is ScanFailure {
  return typeof value === 'object' && 'failed' in value
}

async function scanHere(
  deps: TokenUsageDeps,
  labels: readonly string[] | undefined,
  remoteOwners: boolean
): Promise<ScanResult> {
  const now = (deps.now ?? Date.now)()
  // A scan that fails (its worker cannot start, or the read throws) is reported as failed, never
  // as still reading: a reader that can never finish must not look like a slow first read.
  const scan = deps
    .scan({
      roots: deps.roots(),
      cacheFile: deps.cacheFile,
      windows: windowsOf(labels, now),
      now,
      facts: deps.facts(),
      remoteOwners
    })
    .then(
      (value): ScanResult => value,
      (error: unknown): ScanResult => failure(error)
    )
  // A first read past the wait keeps going in the worker; the next ask is fast. If an earlier
  // scan failed since the last good one (one that hung until its own timeout among them), say so.
  const value = await withTimeout<ScanResult>(
    scan,
    deps.scanWaitMs ?? TOKEN_USAGE_SCAN_WAIT_MS,
    READING
  )
  if (value === READING) {
    const earlier = deps.lastScanError?.()
    return earlier ? failure(earlier) : READING
  }
  return value
}

function machineReply(value: ScanResult, now: number): ForkTokenUsageMachineReply {
  if (value === READING) {
    return { now, reading: true }
  }
  return isFailure(value) ? { now, failed: value.failed } : value.answer
}

export async function readForkTokenUsageMachine(
  deps: TokenUsageDeps,
  params: { windows?: string[] }
): Promise<ForkTokenUsageMachineReply> {
  const value = await scanHere(deps, params.windows, false)
  return machineReply(value, (deps.now ?? Date.now)())
}

function localResult(value: ScanResult): ForkTokenUsageMachineResult {
  const name = TOKEN_USAGE_LOCAL_NAME
  if (value === READING) {
    return { machine: { name, status: 'reading' }, answer: null }
  }
  if (isFailure(value)) {
    return { machine: { name, status: 'failed', error: value.failed }, answer: null }
  }
  return { machine: { name, status: 'ok' }, answer: value.answer }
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
    if ('failed' in reply) {
      return { machine: { name, status: 'failed', error: reply.failed }, answer: null }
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
  const owners = local === READING || isFailure(local) ? {} : (local.remoteOwners ?? {})
  const results: ForkTokenUsageMachineResult[] = [
    localResult(local),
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
