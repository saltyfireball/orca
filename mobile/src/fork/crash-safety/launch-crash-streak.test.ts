// BAD-1993: launches that crash while young count up to safe mode; a crash later on, or a second crash
// in one launch, does not count again; a launch that runs a minute clean ends the streak.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LAUNCH_CRASH_STREAK_KEY,
  LAUNCH_CRASH_WINDOW_MS,
  STABLE_LAUNCH_MS,
  createLaunchCrashStreak,
  parseLaunchCrashStreak,
  startsInSafeMode
} from './launch-crash-streak'

function memoryStorage(initial: string | null = null) {
  const values = new Map<string, string>()
  if (initial !== null) {
    values.set(LAUNCH_CRASH_STREAK_KEY, initial)
  }
  return {
    values,
    getItem: async (key: string) => values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      values.set(key, value)
    }
  }
}

afterEach(() => vi.useRealTimers())

describe('launch crash streak (BAD-1993)', () => {
  it('reads anything unreadable as no streak and starts safe mode from two', () => {
    expect([null, '', 'x', '-3', '1', '250'].map(parseLaunchCrashStreak)).toEqual([
      0, 0, 0, 0, 1, 99
    ])
    expect([0, 1, 2].map(startsInSafeMode)).toEqual([false, false, true])
  })

  it('counts a young launch once, and a crash after the launch window not at all', async () => {
    const storage = memoryStorage('1')
    let now = 1_000
    const launch = createLaunchCrashStreak(storage, () => now, 1_000)
    await launch.noteCrash()
    await launch.noteCrash()
    expect(storage.values.get(LAUNCH_CRASH_STREAK_KEY)).toBe('2')
    expect(
      startsInSafeMode(parseLaunchCrashStreak(storage.values.get(LAUNCH_CRASH_STREAK_KEY)))
    ).toBe(true)

    const late = memoryStorage('1')
    now = 1_000 + LAUNCH_CRASH_WINDOW_MS + 1
    await createLaunchCrashStreak(late, () => now, 1_000).noteCrash()
    expect(late.values.get(LAUNCH_CRASH_STREAK_KEY)).toBe('1')
  })

  it('ends the streak after a clean minute, but not when the launch crashed', async () => {
    vi.useFakeTimers()
    const clean = memoryStorage('3')
    createLaunchCrashStreak(clean, () => 0, 0).startStableTimer()
    await vi.advanceTimersByTimeAsync(STABLE_LAUNCH_MS)
    expect(clean.values.get(LAUNCH_CRASH_STREAK_KEY)).toBe('0')

    const crashed = memoryStorage('1')
    const launch = createLaunchCrashStreak(crashed, () => 0, 0)
    launch.startStableTimer()
    await launch.noteCrash()
    await vi.advanceTimersByTimeAsync(STABLE_LAUNCH_MS)
    expect(crashed.values.get(LAUNCH_CRASH_STREAK_KEY)).toBe('2')
  })
})
