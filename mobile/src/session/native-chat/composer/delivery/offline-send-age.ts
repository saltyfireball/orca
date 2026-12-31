// Fork BAD-2184: a message that waited too long for its computer asks before it is sent.

/** A message older than this no longer goes by itself. */
export const OFFLINE_SEND_MAX_AGE_MS = 30 * 60_000

// The two clocks drift apart by less than this unless the wall clock was changed.
const CLOCK_DRIFT_MS = 60_000

export type OfflineWaitStart = {
  readonly wall: number
  /** The app's running time, which a change of the phone's clock does not move. */
  readonly running: number
}

export const offlineWaitStart = (): OfflineWaitStart => ({
  wall: Date.now(),
  running: performance.now()
})

/** The wait of a message saved with its chat: the running clock starts anew with the app. */
export function offlineWaitSince(writtenAt: number | undefined): OfflineWaitStart | undefined {
  return writtenAt === undefined
    ? undefined
    : { wall: writtenAt, running: performance.now() - (Date.now() - writtenAt) }
}

/** True also when the clock was set back, since the wait can no longer be told. */
export function offlineWaitTooLong(start: OfflineWaitStart | undefined): boolean {
  if (!start) {
    return true
  }
  const now = offlineWaitStart()
  const wall = now.wall - start.wall
  const running = now.running - start.running
  // The running clock can stop while the phone sleeps, so only its excess proves a change.
  return (
    Math.max(wall, running) > OFFLINE_SEND_MAX_AGE_MS || wall < running - CLOCK_DRIFT_MS || wall < 0
  )
}
