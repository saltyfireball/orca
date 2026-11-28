import { describe, expect, it } from 'vitest'
import { clockStamp, createPhaseTimer, formatDuration } from './phase-timing.mjs'

describe('phase timing', () => {
  it('stamps every line and reports each phase with its length', () => {
    const lines = []
    let clock = new Date(2026, 10, 28, 9, 5, 7).getTime()
    const timer = createPhaseTimer({ prefix: '[x]', now: () => clock, write: (l) => lines.push(l) })
    timer.start('install')
    clock += 75_000
    timer.start('build')
    clock += 41_000
    timer.log('done')
    expect(lines).toEqual([
      '[x] 09:05:07 phase install started',
      '[x] 09:06:22 phase install took 1m15s',
      '[x] 09:06:22 phase build started',
      '[x] 09:07:03 done'
    ])
    expect(timer.summary()).toBe('install 1m15s, build 41s')
  })

  it('formats clock and durations', () => {
    expect(clockStamp(new Date(2026, 0, 2, 3, 4, 5))).toBe('03:04:05')
    expect(formatDuration(59_400)).toBe('59s')
    expect(formatDuration(3_725_000)).toBe('62m05s')
  })
})
