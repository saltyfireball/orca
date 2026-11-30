// BAD-1207: startup time and main's memory are readable from the trace.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setActiveSink } from '../../observability/tracer'
import { logStartupMilestone } from '../../startup/diagnostics/startup-diagnostics'
import {
  _resetStartupPhasesForTests,
  PROCESS_MEMORY_SAMPLE_MS,
  startProcessMemorySample
} from './process-trace-samples'

type SpanRecord = {
  name?: string
  startTimeUnixNano?: string
  durationMs?: number
  attributes?: Record<string, unknown>
}
const records: SpanRecord[] = []

beforeEach(() => {
  setActiveSink({ push: (record: SpanRecord) => records.push(record), flush() {}, close() {} })
})

afterEach(() => {
  setActiveSink(null)
  records.length = 0
  _resetStartupPhasesForTests()
  vi.useRealTimers()
})

it('writes one app.startup span from process start, with each milestone once', () => {
  logStartupMilestone('app-ready')
  logStartupMilestone('startup-service-start', { service: 'one' })
  logStartupMilestone('startup-service-start', { service: 'two' })
  logStartupMilestone('did-finish-load')
  logStartupMilestone('did-finish-load')
  const spans = records.filter((record) => record.name === 'app.startup')
  expect(spans).toHaveLength(1)
  const [span] = spans
  expect(BigInt(span.startTimeUnixNano ?? '0') / 1_000_000n).toBe(
    BigInt(Math.round(performance.timeOrigin))
  )
  // Start and end are wall-clock ms, milestones monotonic: allow rounding between the two clocks.
  expect(span.durationMs).toBeGreaterThanOrEqual(
    Number(span.attributes?.['startup.did-finish-loadMs']) - 5
  )
  expect(Object.keys(span.attributes ?? {}).sort()).toEqual([
    'startup.app-readyMs',
    'startup.did-finish-loadMs',
    'startup.process',
    'startup.startup-service-startMs'
  ])
})

it('samples memory every 5 minutes', () => {
  vi.useFakeTimers()
  const mb = 1_048_576
  const stop = startProcessMemorySample('main', () => ({
    rss: 700 * mb,
    heapUsed: 200 * mb,
    heapTotal: 300 * mb,
    external: 10 * mb,
    arrayBuffers: 5 * mb
  }))
  vi.advanceTimersByTime(PROCESS_MEMORY_SAMPLE_MS * 2)
  stop()
  vi.advanceTimersByTime(PROCESS_MEMORY_SAMPLE_MS)
  const spans = records.filter((record) => record.name === 'process.memory')
  expect(spans).toHaveLength(2)
  expect(spans[0].attributes).toMatchObject({ 'memory.process': 'main', 'memory.rssMb': 700 })
})
