// Update check trace (BAD-1854, FORK.md "Update check failures in the trace"): a failed update check
// showed only "Couldn't reach the update server" and left nothing in main.trace.ndjson, so the step
// that failed (which request, which HTTP status) could not be read afterwards. Each request of a
// check that fails is noted here, and the check's failure writes one span naming them.
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { drainActiveSinkAsync, startSpan } from '../../observability/tracer'

export const UPDATE_CHECK_FAILED_TRACE = 'updater_check_failed'
export const DEV_LOOKUP_FAILED_TRACE = 'updater_dev_lookup_failed'

/** The steps of a check that make a request; the span's `stage` is the last one that failed. */
export type UpdateCheckStage =
  | 'dev-list'
  | 'dev-manifest'
  | 'release-feed'
  | 'latest-release'
  | 'release-manifest'
  | 'release-asset'

type FailedRequest = {
  stage: UpdateCheckStage
  url: string
  /** HTTP status, or null when no answer came (timeout, network error). */
  status: number | null
  error: string | null
  at: number
}

/** Requests kept: enough to name every probe one check makes, bounded for a stuck one. */
const MAX_NOTED = 8
/**
 * A failed check names only requests this recent: longer than one check runs (dev lookup, feed with
 * retries, latest release and its probes), so an earlier check's failures are not blamed on it.
 */
const NOTE_WINDOW_MS = 90_000
/** One check's failure can reach sendCheckFailureStatus from the promise and from the error event. */
const REPEAT_WINDOW_MS = 2_000
let noted: FailedRequest[] = []
let lastFailure: { key: string; at: number } | null = null
let feedUrl: string | null = null

/** The feed electron-updater was last pointed at (getGenericUpdateFeedOptions builds every one). */
export function noteUpdateFeedUrl(url: string): void {
  feedUrl = url
}

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

/** The feed electron-updater was last given, or null before the first check. */
export function lastUpdateFeedUrl(): string | null {
  return feedUrl
}

/**
 * BAD-1990: one span per update check event (start, result, deferral, repair), in the trace only.
 * Written like a durable breadcrumb (a crash.breadcrumb span named updater_check_*) so the same
 * search finds them, but kept out of the crash report's breadcrumb list, which a check every 10
 * minutes would fill.
 */
export function traceUpdateCheckEvent(
  name: string,
  data: Record<string, string | number | boolean | null>
): void {
  startSpan('crash.breadcrumb', {
    attributes: {
      kind: 'crash-breadcrumb',
      'breadcrumb.name': name,
      'breadcrumb.data': data
    }
  }).end()
  drainActiveSinkAsync()
  console.info(`[updater] ${name} ${JSON.stringify(data)}`)
}

/** Notes a request of the check that did not answer, or answered other than 2xx/3xx. */
export function noteUpdateCheckRequest(
  stage: UpdateCheckStage,
  url: string,
  outcome: { status?: number | null; error?: unknown }
): void {
  const status = outcome.status ?? null
  if (status !== null && status < 400 && outcome.error === undefined) {
    return
  }
  const request: FailedRequest = {
    stage,
    url,
    status,
    error: outcome.error === undefined ? null : errorText(outcome.error),
    at: Date.now()
  }
  const last = noted.at(-1)
  if (last && last.stage === stage && last.url === url) {
    // A retry of the same request (or the error a 5xx is rethrown as): one entry, and the HTTP
    // status, once one is known, is the clearer answer.
    if (status !== null || last.status === null) {
      noted[noted.length - 1] = request
    }
    return
  }
  noted.push(request)
  if (noted.length > MAX_NOTED) {
    noted.shift()
  }
}

function describe(request: FailedRequest): string {
  const answer = request.status !== null ? `HTTP ${request.status}` : (request.error ?? 'no answer')
  return `${request.stage} ${request.url}: ${answer}`
}

function requestFields(recent: FailedRequest[]): Record<string, string | number | null> {
  const last = recent.at(-1)
  const fields: Record<string, string | number | null> = {
    stage: last?.stage ?? 'updater',
    url: last?.url ?? null,
    http_status: last?.status ?? null,
    request_error: last?.error ?? null,
    failed_requests: recent.length
  }
  // Earlier failed requests of the same check, newest first, one field each (240 characters).
  recent
    .slice(0, -1)
    .toReversed()
    .slice(0, 3)
    .forEach((request, index) => {
      fields[`earlier_${index + 1}`] = describe(request)
    })
  return fields
}

/**
 * The check failed: one span with the message the updater got (before any coded copy replaces it)
 * and the request that failed. Called from sendCheckFailureStatus, so every failed check writes it.
 */
export function traceUpdateCheckFailure(
  message: string,
  details: { source: string; userInitiated: boolean }
): void {
  const key = `${message}\0${details.userInitiated}`
  const now = Date.now()
  if (lastFailure && lastFailure.key === key && now - lastFailure.at < REPEAT_WINDOW_MS) {
    return
  }
  lastFailure = { key, at: now }
  const recent = noted.filter((request) => now - request.at <= NOTE_WINDOW_MS)
  // Reported once: a later check's failure names only its own requests.
  noted = []
  recordDurableCrashBreadcrumb(
    UPDATE_CHECK_FAILED_TRACE,
    {
      message,
      source: details.source,
      user_initiated: details.userInitiated,
      feed_url: feedUrl,
      ...requestFields(recent)
    },
    message
  )
  const last = recent.at(-1)
  console.warn(`[updater] check failed: ${message}${last ? ` (${describe(last)})` : ''}`)
}

/**
 * The dev list could not be read: the check goes on as a release check, so no dev build is offered.
 * Not a failed check, but the reason a dev build was not offered, so it is traced too.
 */
export function traceDevLookupFailure(
  url: string,
  outcome: { status?: number; error?: unknown }
): void {
  noteUpdateCheckRequest('dev-list', url, outcome)
  recordDurableCrashBreadcrumb(DEV_LOOKUP_FAILED_TRACE, {
    stage: 'dev-list',
    url,
    http_status: outcome.status ?? null,
    request_error: outcome.error === undefined ? null : errorText(outcome.error)
  })
}
