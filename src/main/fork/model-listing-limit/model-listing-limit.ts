import { AgentModelCatalogProbeError } from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'

/** Real listings finish within seconds, and slow ones answer in between: over a minute of silence is a hang. */
const QUIET_LIMIT_MS = 2 * 60_000
/** Longer than any probe takes to end its processes; past it the listing is released regardless. */
const STOP_LIMIT_MS = 30_000

/** Ends a listing its CLI has stopped answering. Each result it reports starts the limit again. */
export function forkModelListingLimit(agent: string, retired: AbortSignal) {
  const ended = new AbortController()
  const abandoned = Promise.withResolvers<never>()
  abandoned.promise.catch(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  let finished = false
  const end = (): void => {
    const error = new AgentModelCatalogProbeError(
      `${agent} listing gave no answer for ${QUIET_LIMIT_MS}ms`,
      'timeout'
    )
    ended.abort(error)
    timer = setTimeout(() => abandoned.reject(error), STOP_LIMIT_MS)
  }
  const progressed = (): void => {
    if (!finished && !ended.signal.aborted) {
      clearTimeout(timer)
      timer = setTimeout(end, QUIET_LIMIT_MS)
    }
  }
  return {
    signal: AbortSignal.any([retired, ended.signal]),
    progressed,
    /** The timeout that ended the listing, whatever its probe then failed with. */
    timedOut: (): Error | undefined => (ended.signal.aborted ? ended.signal.reason : undefined),
    within: <T>(listing: Promise<T>): Promise<T> => Promise.race([listing, abandoned.promise]),
    finish: (): void => {
      finished = true
      clearTimeout(timer)
    }
  }
}
