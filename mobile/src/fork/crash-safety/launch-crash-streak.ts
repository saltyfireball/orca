// Fork (BAD-1993): launches that crash on their first screen. A host's data can crash every render
// the app makes, so each launch lands on the error screen again. After LAUNCH_CRASH_SAFE_MODE_AT such
// launches in a row the next one starts in safe mode: no host is dialed, and the owner can copy the
// crash report or forget a computer before starting normally.
import AsyncStorage from '@react-native-async-storage/async-storage'

export const LAUNCH_CRASH_STREAK_KEY = 'blackfish.launch-crash-streak.v1'
/** Consecutive crashing launches that start the next launch in safe mode. */
export const LAUNCH_CRASH_SAFE_MODE_AT = 2
/** A crash this soon after the JS runtime started counts as a crashing launch. */
export const LAUNCH_CRASH_WINDOW_MS = 30_000
/** A launch that runs this long without a crash ends the streak. */
export const STABLE_LAUNCH_MS = 60_000

const MAX_STREAK = 99

export type LaunchCrashStreakStorage = {
  getItem: (key: string) => Promise<string | null>
  setItem: (key: string, value: string) => Promise<void>
}

/** The stored count, 0 for anything missing or unreadable. */
export function parseLaunchCrashStreak(raw: string | null | undefined): number {
  const count = Number.parseInt(raw ?? '', 10)
  return Number.isFinite(count) && count > 0 ? Math.min(count, MAX_STREAK) : 0
}

export function startsInSafeMode(streak: number): boolean {
  return streak >= LAUNCH_CRASH_SAFE_MODE_AT
}

/**
 * One launch's view of the streak. `noteCrash` counts this launch once, and only while it is young;
 * `startStableTimer` ends the streak once the launch has run STABLE_LAUNCH_MS without a crash.
 */
export function createLaunchCrashStreak(
  storage: LaunchCrashStreakStorage,
  now: () => number,
  startedAt: number
) {
  let counted = false
  let crashed = false
  return {
    async noteCrash(): Promise<void> {
      crashed = true
      if (counted || now() - startedAt > LAUNCH_CRASH_WINDOW_MS) {
        return
      }
      counted = true
      const streak = parseLaunchCrashStreak(await storage.getItem(LAUNCH_CRASH_STREAK_KEY))
      await storage.setItem(LAUNCH_CRASH_STREAK_KEY, String(Math.min(streak + 1, MAX_STREAK)))
    },
    async reset(): Promise<void> {
      await storage.setItem(LAUNCH_CRASH_STREAK_KEY, '0')
    },
    startStableTimer(): () => void {
      const timer = setTimeout(() => {
        if (!crashed) {
          void storage.setItem(LAUNCH_CRASH_STREAK_KEY, '0').catch(() => {})
        }
      }, STABLE_LAUNCH_MS)
      return () => clearTimeout(timer)
    }
  }
}

const jsStartedAt = Date.now()

export const launchCrashStreak = createLaunchCrashStreak(AsyncStorage, Date.now, jsStartedAt)
