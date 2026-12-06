// SLRM-2098 (FORK.md "Agent launch queue"): the one seam a memory guard plugs into. While it
// answers `hold: true`, new launches queue even with free slots (waking an existing chat still
// follows the resume setting). Nothing here measures memory; the default never holds.
export type LaunchHoldVerdict = {
  hold: boolean
  reason?: string
  /** BAD-1523: a launch queued this long starts anyway when the queue has room; unset holds until
   *  the hold lifts. */
  maxWaitMs?: number
}

/** BAD-1523: a launch that waited `waitedMs` is past the hold (none, or its limit waited out). */
export function pastLaunchHold(hold: LaunchHoldVerdict, waitedMs: number): boolean {
  return !hold.hold || (hold.maxWaitMs !== undefined && waitedMs >= hold.maxWaitMs)
}

/** BAD-1523: one log line for a launch that starts past a hold's limit. */
export function noteStartedPastHold(key: string, hold: LaunchHoldVerdict, waitedMs: number): void {
  if (hold.hold) {
    console.info(
      `[fork agent queue] ${key} starts past the hold (${hold.reason ?? 'held'}) after ${Math.round(waitedMs / 1000)} s`
    )
  }
}

let holdReader: () => LaunchHoldVerdict = () => ({ hold: false })

export function shouldHoldLaunches(): LaunchHoldVerdict {
  try {
    return holdReader()
  } catch {
    // A failing guard never blocks launches.
    return { hold: false }
  }
}

/** Install the guard; pass null to go back to never holding. Call `notifyLaunchHoldChanged` when it lifts. */
export function setLaunchHoldReader(reader: (() => LaunchHoldVerdict) | null): void {
  holdReader = reader ?? (() => ({ hold: false }))
}

let holdChanged: () => void = () => {}

/** The guard calls this when its verdict changes so waiting launches start without a poll. */
export function notifyLaunchHoldChanged(): void {
  holdChanged()
}

export function onLaunchHoldChanged(listener: () => void): void {
  holdChanged = listener
}
