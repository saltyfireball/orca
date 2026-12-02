// Token usage (FORK.md, BAD-1367): the scan worker's one request. Reads the session logs that
// changed, sums each window per Claude session, and names each session's chat, worker and bot.
// Plain data in and out (structured clone). Runs in the scan worker; never imported by main.
import type {
  ForkTokenUsageMachineAnswer,
  ForkTokenUsageRow
} from '../../../shared/fork/token-usage'
import { TokenTranscriptCache, type SessionSum } from './token-usage-transcripts'
import {
  TokenUsageOwners,
  type RemoteDispatchOwner,
  type TokenUsageFacts
} from './token-usage-owners'
import { addForkTokens, FORK_NO_TOKENS } from '../../../shared/fork/token-usage'

export type TokenUsageScanRequest = {
  id: number
  /** Folders whose session logs are read (each Claude config folder's `projects`). */
  roots: string[]
  /** Where the worker keeps its per-file cache; null keeps it in memory only. */
  cacheFile: string | null
  windows: { label: string; sinceMs: number }[]
  now: number
  facts: TokenUsageFacts
  /** Also name the bot and item of each worker this machine started on a paired server. */
  remoteOwners: boolean
}

export type TokenUsageScanValue = {
  answer: ForkTokenUsageMachineAnswer
  remoteOwners?: Record<string, RemoteDispatchOwner>
}

export type TokenUsageScanResponse =
  | { id: number; ok: true; value: TokenUsageScanValue }
  | { id: number; ok: false; error: string }

const caches = new Map<string, TokenTranscriptCache>()

function cacheFor(file: string | null): TokenTranscriptCache {
  const key = file ?? ''
  let cache = caches.get(key)
  if (!cache) {
    cache = new TokenTranscriptCache(file)
    caches.set(key, cache)
  }
  return cache
}

/** Tests: forget the in-memory caches, as a new worker thread starts without them. */
export function _resetTokenUsageCachesForTests(): void {
  caches.clear()
}

function rowsOf(
  sums: Map<string, SessionSum>,
  owners: TokenUsageOwners,
  cwds: ReadonlyMap<string, string>
): ForkTokenUsageRow[] {
  const rows = new Map<string, ForkTokenUsageRow>()
  for (const [session, sum] of sums) {
    const owner = owners.ownerOf(session, cwds.get(session))
    const row = rows.get(owner.key) ?? { ...owner, sessions: 0, models: {} }
    row.sessions += 1
    for (const [model, counts] of Object.entries(sum.models)) {
      row.models[model] ??= { ...FORK_NO_TOKENS }
      addForkTokens(row.models[model], counts)
    }
    rows.set(owner.key, row)
  }
  return [...rows.values()]
}

export async function runTokenUsageScan(
  request: Omit<TokenUsageScanRequest, 'id'>
): Promise<TokenUsageScanValue> {
  const cache = cacheFor(request.cacheFile)
  const oldest = Math.min(...request.windows.map((window) => window.sinceMs))
  const files = await cache.refresh(request.roots, oldest, request.now)
  await cache.persist()
  const owners = new TokenUsageOwners(request.facts)
  const sums = cache.sums(request.windows, request.now)
  const cwds = cache.cwds()
  return {
    answer: {
      now: request.now,
      files,
      windows: request.windows.map((window, index) => ({
        label: window.label,
        sinceMs: window.sinceMs,
        rows: rowsOf(sums[index], owners, cwds)
      }))
    },
    ...(request.remoteOwners ? { remoteOwners: owners.remoteOwners() } : {})
  }
}

export async function handleTokenUsageScan(
  request: TokenUsageScanRequest
): Promise<TokenUsageScanResponse> {
  try {
    const { id, ...body } = request
    return { id, ok: true, value: await runTokenUsageScan(body) }
  } catch (error) {
    return {
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
