// Update check watch (BAD-1990, FORK.md "Dev build lane"): a Mac on the dev channel ran a Dev
// build for hours after newer dev builds and a release were published, and its trace held no sign
// of a check. Stock Orca's automatic checks are a chain of one-shot timers: each check that
// settles arms the next. A few paths settle a check without arming one (a check that ends
// user-initiated after the timer already fired, a launch whose attempt a stray result status
// ended, which leaves backgroundCheckLaunchPending set so every later check, wake check and
// Check for Updates click is skipped), and a successful or skipped check writes nothing. This
// layer keeps the chain alive and traces it:
// - every check start, every check result, and (at most once an hour per reason) every skipped
//   check, as updater_check_* spans in main.trace.ndjson;
// - after any check settles, and on each poll of the update nudge (every 30 minutes, and on wake
//   and focus), an orphaned launch flag is released, a Checking status no check has owned for 10
//   minutes ends, and a missing timer is armed again (traced as updater_check_repaired);
// - a check overdue (dev: three 10 minute intervals; release: the daily check an hour late) is
//   traced with what holds it (updater_check_overdue), at most once an hour.
// createUpdaterCollaborators installs it over the parts it watches, so stock files carry that and one
// line in update-check-schedule.ts (the fired timer clears its handle). The watch adds
// no timer of its own: it rides the nudge poll, which runs whether or not updates are on.
import { app } from 'electron'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import type { UpdaterCollaborators } from '../../updater/updater-collaborators'
import { AUTO_UPDATE_CHECK_INTERVAL_MS } from '../../updater/lifecycle/updater-state'
import { isMacInstallRequested } from '../../updater/mac-install/updater-mac-install'
import { forkDevUpdateChannelOn, forkUpdateChannelSetting } from './dev-update-feed'
import { FORK_DEV_UPDATE_CHECK_INTERVAL_MS } from './dev-update-cadence'
import { lastUpdateFeedUrl, traceUpdateCheckEvent } from './update-check-trace'

export const UPDATE_CHECK_STARTED_TRACE = 'updater_check_started'
export const UPDATE_CHECK_RESULT_TRACE = 'updater_check_result'
export const UPDATE_CHECK_SKIPPED_TRACE = 'updater_check_skipped'
export const UPDATE_CHECK_REPAIRED_TRACE = 'updater_check_repaired'
export const UPDATE_CHECK_OVERDUE_TRACE = 'updater_check_overdue'

/** The same skip reason, or an overdue check, is traced at most this often. */
const REPEAT_TRACE_MS = 60 * 60 * 1000

const CHECK_RESULTS: ReadonlySet<UpdateStatus['state']> = new Set([
  'idle',
  'not-available',
  'available',
  'error',
  'downloading',
  'downloaded'
])
const isCheckResult = (state: UpdateStatus['state']): boolean => CHECK_RESULTS.has(state)

type Snapshot = Record<string, string | number | boolean | null>

/** The updater parts the watch reads, and whose methods it wraps. */
type WatchedUpdater = Pick<
  UpdaterCollaborators,
  | 'settings'
  | 'feed'
  | 'available'
  | 'check'
  | 'status'
  | 'schedule'
  | 'results'
  | 'checks'
  | 'monitors'
  | 'handoff'
  | 'macStaging'
>

export class ForkUpdateCheckWatch {
  private forkOpenCheck: { trigger: string; at: number } | null = null
  private forkLastCheckStartAt = Date.now()
  private forkLastSkip: { key: string; at: number } | null = null
  private forkLastOverdueAt = 0
  private forkStaleCheckingSince: number | null = null
  /** Set once startup armed its own schedule; the nudge poll at startup runs before that. */
  private forkWatchOn = false

  constructor(private readonly updater: WatchedUpdater) {}

  /** Wraps the methods every automatic, manual and nudge check goes through. */
  install(): void {
    const { check, status, results, checks, monitors } = this.updater

    const start = monitors.start.bind(monitors)
    monitors.start = (options) => {
      this.forkLastCheckStartAt = Date.now()
      start(options)
      this.forkWatchOn = true
    }

    const pollNudge = monitors['checkForNudge'].bind(monitors)
    monitors['checkForNudge'] = async () => {
      this.forkWatchTick()
      await pollNudge()
    }

    const runInBackground = checks.runInBackground.bind(checks)
    checks.runInBackground = (nudgeId) => {
      const launched = runInBackground(nudgeId)
      if (launched) {
        this.forkNoteCheckStart('automatic')
      } else {
        this.forkNoteSkip()
      }
      return launched
    }

    const checkFromMenu = checks.checkFromMenu.bind(checks)
    checks.checkFromMenu = (options) => {
      const before = check.attempts.activeId
      checkFromMenu(options)
      const after = check.attempts.activeId
      if (after !== null && after !== before) {
        this.forkNoteCheckStart('manual')
      }
    }

    const send = status.send.bind(status)
    status.send = (next, options) => {
      this.forkNoteCheckResult(next)
      send(next, options)
      // Download progress repeats many times a second and arms nothing.
      if (next.state !== 'downloading' && isCheckResult(next.state)) {
        this.forkKeepScheduleSoon()
      }
    }

    const settleAfterGrace = results.settleAfterGrace.bind(results)
    results.settleAfterGrace = (attemptId) => {
      settleAfterGrace(attemptId)
      this.forkKeepScheduleSoon()
    }
  }

  private forkNoteCheckResult(status: UpdateStatus): void {
    const open = this.forkOpenCheck
    if (!open || !isCheckResult(status.state)) {
      return
    }
    this.forkOpenCheck = null
    traceUpdateCheckEvent(UPDATE_CHECK_RESULT_TRACE, {
      outcome: status.state,
      trigger: open.trigger,
      version: 'version' in status && typeof status.version === 'string' ? status.version : null,
      message_code:
        'messageCode' in status && typeof status.messageCode === 'string'
          ? status.messageCode
          : null,
      user_initiated: 'userInitiated' in status ? Boolean(status.userInitiated) : false,
      feed_url: lastUpdateFeedUrl(),
      duration_ms: Date.now() - open.at
    })
  }

  private forkNoteCheckStart(trigger: string): void {
    const open = this.forkOpenCheck
    if (open) {
      // The previous check ended with no status (superseded, or stalled before it launched).
      traceUpdateCheckEvent(UPDATE_CHECK_RESULT_TRACE, {
        outcome: 'no-result',
        trigger: open.trigger,
        version: null,
        message_code: null,
        user_initiated: false,
        feed_url: lastUpdateFeedUrl(),
        duration_ms: Date.now() - open.at
      })
    }
    this.forkLastCheckStartAt = Date.now()
    this.forkOpenCheck = { trigger, at: Date.now() }
    traceUpdateCheckEvent(UPDATE_CHECK_STARTED_TRACE, {
      trigger,
      channel: forkUpdateChannelSetting(),
      app_version: app.getVersion(),
      attempt: this.updater.check.attempts.activeId
    })
  }

  private forkNoteSkip(): void {
    const snapshot = this.forkSnapshot()
    const key = JSON.stringify({ ...snapshot, since_check_s: null })
    const now = Date.now()
    if (this.forkLastSkip?.key === key && now - this.forkLastSkip.at < REPEAT_TRACE_MS) {
      return
    }
    this.forkLastSkip = { key, at: now }
    traceUpdateCheckEvent(UPDATE_CHECK_SKIPPED_TRACE, snapshot)
  }

  /** What decides whether a check can run now, for the trace. */
  private forkSnapshot(): Snapshot {
    const { settings, feed, available, check, status, schedule, handoff, macStaging } = this.updater
    return {
      state: status.current.state,
      enabled: settings.areBackgroundChecksEnabled(),
      channel: forkUpdateChannelSetting(),
      timer_armed: schedule.isArmed,
      attempt: check.attempts.activeId,
      launch_pending: check.launchPending,
      download_in_flight: available.isDownloadInFlight,
      mac_staging: macStaging.version,
      install_pending: handoff.isRequested,
      mac_install_requested: isMacInstallRequested(),
      build_selection: feed.isSelectingBuild,
      source: feed.source,
      pinned: feed.isPinnedBuild,
      since_check_s: Math.round((Date.now() - this.forkLastCheckStartAt) / 1000)
    }
  }

  private forkKeepScheduleSoon(): void {
    if (!this.forkWatchOn) {
      return
    }
    // After the caller has armed (or chosen not to arm) its own next check.
    setTimeout(() => this.forkKeepSchedule('settled'), 0).unref?.()
  }

  /** Releases an orphaned launch, ends an unowned Checking status and arms a missing timer. */
  private forkKeepSchedule(trigger: 'settled' | 'watch'): void {
    const { settings, feed, check, status, schedule } = this.updater
    if (!this.forkWatchOn || !settings.areBackgroundChecksEnabled()) {
      return
    }
    const repaired: string[] = []
    const snapshot = this.forkSnapshot()
    if (check.launchPending && check.attempts.activeId === null) {
      // Its attempt was ended by another path before it launched: nothing will clear the flag,
      // and every later check (automatic, wake, Check for Updates) would wait on it.
      check.forgetLaunch()
      repaired.push('orphaned-launch')
    }
    const staleChecking =
      status.current.state === 'checking' &&
      check.attempts.activeId === null &&
      !check.launchPending &&
      !feed.isSelectingBuild
    // A Checking status no check owns ends nothing by itself; one unowned for 10 minutes ends.
    const now = Date.now()
    if (!staleChecking) {
      this.forkStaleCheckingSince = null
    } else if (this.forkStaleCheckingSince === null) {
      this.forkStaleCheckingSince = now
    } else if (now - this.forkStaleCheckingSince >= FORK_DEV_UPDATE_CHECK_INTERVAL_MS) {
      this.forkStaleCheckingSince = null
      check.releaseFromUser()
      status.send({ state: 'idle' })
      repaired.push('stale-checking')
    }
    const inFlight =
      check.attempts.activeId !== null || check.launchPending || status.current.state === 'checking'
    if (!schedule.isArmed && !inFlight) {
      const lastCheck = settings.lastCheckAt()
      const sinceLast = lastCheck === null ? Number.POSITIVE_INFINITY : now - lastCheck
      // The time the daily check has left; the dev cadence clamps it to 10 minutes.
      schedule.scheduleIn(
        Math.max(
          0,
          Math.min(AUTO_UPDATE_CHECK_INTERVAL_MS, AUTO_UPDATE_CHECK_INTERVAL_MS - sinceLast)
        )
      )
      repaired.push('timer')
    }
    if (repaired.length === 0) {
      return
    }
    traceUpdateCheckEvent(UPDATE_CHECK_REPAIRED_TRACE, {
      ...snapshot,
      repaired: repaired.join(','),
      found_by: trigger
    })
  }

  private forkWatchTick(): void {
    this.forkKeepSchedule('watch')
    if (!this.forkWatchOn || !this.updater.settings.areBackgroundChecksEnabled()) {
      return
    }
    // Dev: three missed 10 minute checks; release: the daily check an hour late.
    const overdueMs = forkDevUpdateChannelOn()
      ? 3 * FORK_DEV_UPDATE_CHECK_INTERVAL_MS
      : AUTO_UPDATE_CHECK_INTERVAL_MS + REPEAT_TRACE_MS
    const now = Date.now()
    if (
      now - this.forkLastCheckStartAt > overdueMs &&
      now - this.forkLastOverdueAt >= REPEAT_TRACE_MS
    ) {
      this.forkLastOverdueAt = now
      traceUpdateCheckEvent(UPDATE_CHECK_OVERDUE_TRACE, this.forkSnapshot())
    }
  }
}
