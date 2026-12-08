// Dev update cadence (BAD-1602, FORK.md "Dev build lane"): stock Orca checks once a day, so a Mac on
// the dev channel took up to a day to see a dev build. On dev the next automatic check is at most
// this far off.
import { forkDevUpdateChannelOn } from './dev-update-feed'

export const FORK_DEV_UPDATE_CHECK_INTERVAL_MS = 10 * 60 * 1000

export function forkDevUpdateCheckDelayMs(delayMs: number): number {
  return forkDevUpdateChannelOn() ? Math.min(delayMs, FORK_DEV_UPDATE_CHECK_INTERVAL_MS) : delayMs
}
