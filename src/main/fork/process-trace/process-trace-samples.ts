// Process trace samples (FORK.md, BAD-1207): the trace shows how long startup took, phase by
// phase, and how main's and orcad's memory moves over hours. Both write nothing without a sink.
import { hasActiveTraceSink, startSpan } from '../../observability/tracer'

export const PROCESS_MEMORY_SAMPLE_MS = 5 * 60_000
/** The window has loaded: everything after it is the app running, not starting. */
export const STARTUP_END_PHASE = 'did-finish-load'
/** Milestones repeat with details (one per startup service); the first of each name is enough. */
const MAX_STARTUP_PHASES = 64

const startupPhases = new Map<string, number>()
let startupReported = false

const mb = (bytes: number): number => Math.round((bytes / 1_048_576) * 10) / 10

/** A startup milestone at ms since process start; the end phase writes one app.startup span from process start. */
export function recordStartupPhase(phase: string, atMs: number = performance.now()): void {
  if (startupReported) {
    return
  }
  if (!startupPhases.has(phase) && startupPhases.size < MAX_STARTUP_PHASES) {
    startupPhases.set(phase, Math.round(atMs))
  }
  if (phase !== STARTUP_END_PHASE) {
    return
  }
  startupReported = true
  if (!hasActiveTraceSink()) {
    return
  }
  const attributes: Record<string, unknown> = { 'startup.process': 'main' }
  for (const [name, ms] of startupPhases) {
    attributes[`startup.${name}Ms`] = ms
  }
  startSpan('app.startup', {
    attributes,
    startTimeUnixNano: BigInt(Math.round(performance.timeOrigin)) * 1_000_000n
  }).end()
}

export function _resetStartupPhasesForTests(): void {
  startupPhases.clear()
  startupReported = false
}

/** One process.memory span every 5 minutes; the timer never holds the process open. */
export function startProcessMemorySample(
  processKind: 'main' | 'orcad',
  memoryUsage: () => NodeJS.MemoryUsage = () => process.memoryUsage()
): () => void {
  const timer = setInterval(() => {
    if (!hasActiveTraceSink()) {
      return
    }
    const usage = memoryUsage()
    startSpan('process.memory', {
      attributes: {
        'memory.process': processKind,
        'memory.rssMb': mb(usage.rss),
        'memory.heapUsedMb': mb(usage.heapUsed),
        'memory.heapTotalMb': mb(usage.heapTotal),
        'memory.externalMb': mb(usage.external),
        'memory.arrayBuffersMb': mb(usage.arrayBuffers)
      }
    }).end()
  }, PROCESS_MEMORY_SAMPLE_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}
