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
// A layer of the updater's class chain (UpdaterRemoteStatus extends it), so stock files carry one
// line of it and one in updater-scheduling.ts (the fired timer clears its handle). The watch adds
// no timer of its own: it rides the nudge poll, which runs whether or not updates are on.
import { app } from 'electron'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
import { UpdaterNudge } from '../../updater/nudges/updater-nudge'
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

export abstract class ForkUpdateCheckWatch extends UpdaterNudge {
  private forkOpenCheck: { trigger: string; at: number } | null = null
  private forkLastCheckStartAt = Date.now()
  private forkLastSkip: { key: string; at: number } | null = null
  private forkLastOverdueAt = 0
  private forkStaleCheckingSince: number | null = null
  /** Set once startup armed its own schedule; the nudge poll at startup runs before that. */
  private forkWatchOn = false

  protected override startAutomaticUpdateMonitors(options?: {
    lastUpdateCheckAt?: number | null
    forceImmediate?: boolean
  }): void {
    this.forkLastCheckStartAt = Date.now()
    super.startAutomaticUpdateMonitors(options)
    this.forkWatchOn = true
  }

  protected override async checkForUpdateNudge(): Promise<void> {
    this.forkWatchTick()
    await super.checkForUpdateNudge()
  }

  protected override runBackgroundUpdateCheck(nudgeId?: string | null): boolean {
    const launched = super.runBackgroundUpdateCheck(nudgeId)
    if (launched) {
      this.forkNoteCheckStart('automatic')
    } else {
      this.forkNoteSkip()
    }
    return launched
  }

  protected override checkForUpdatesFromMenu(options?: UpdateCheckOptions): void {
    const before = this.checkAttempts.activeId
    super.checkForUpdatesFromMenu(options)
    const after = this.checkAttempts.activeId
    if (after !== null && after !== before) {
      this.forkNoteCheckStart('manual')
    }
  }

  protected override sendStatus(status: UpdateStatus, options?: { force?: boolean }): void {
    const open = this.forkOpenCheck
    if (open && isCheckResult(status.state)) {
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
    super.sendStatus(status, options)
    // Download progress repeats many times a second and arms nothing.
    if (status.state !== 'downloading' && isCheckResult(status.state)) {
      this.forkKeepScheduleSoon()
    }
  }

  protected override handleSettledUpdateCheckPromise(attemptId: number): void {
    super.handleSettledUpdateCheckPromise(attemptId)
    this.forkKeepScheduleSoon()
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
      attempt: this.checkAttempts.activeId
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
    return {
      state: this.currentStatus.state,
      enabled: this.areBackgroundUpdateChecksEnabled(),
      channel: forkUpdateChannelSetting(),
      timer_armed: this.autoUpdateCheckTimer !== null,
      attempt: this.checkAttempts.activeId,
      launch_pending: this.backgroundCheckLaunchPending,
      download_in_flight: this.downloadInFlight,
      mac_staging: this.macInstallerStagingVersion,
      install_pending: this.pendingQuitAndInstallTimer !== null || this.quitAndInstallInProgress,
      mac_install_requested: isMacInstallRequested(),
      build_selection: this.localBuildSelectionInProgress || this.pinnedBuildSelectionInProgress,
      source: this.activeUpdateSource,
      pinned: this.isPinnedBuildActive,
      since_check_s: Math.round((Date.now() - this.forkLastCheckStartAt) / 1000)
    }
  }

  private forkKeepScheduleSoon(): void {
    // After the caller has armed (or chosen not to arm) its own next check.
    setTimeout(() => this.forkKeepSchedule('settled'), 0).unref?.()
  }

  /** Releases an orphaned launch, ends an unowned Checking status and arms a missing timer. */
  private forkKeepSchedule(trigger: 'settled' | 'watch'): void {
    if (!this.forkWatchOn || !this.areBackgroundUpdateChecksEnabled()) {
      return
    }
    const repaired: string[] = []
    const snapshot = this.forkSnapshot()
    if (this.backgroundCheckLaunchPending && this.checkAttempts.activeId === null) {
      // Its attempt was ended by another path before it launched: nothing will clear the flag,
      // and every later check (automatic, wake, Check for Updates) would wait on it.
      this.backgroundCheckLaunchPending = false
      this.backgroundCheckPromotedToUserInitiated = false
      repaired.push('orphaned-launch')
    }
    const staleChecking =
      this.currentStatus.state === 'checking' &&
      this.checkAttempts.activeId === null &&
      !this.backgroundCheckLaunchPending &&
      !this.localBuildSelectionInProgress &&
      !this.pinnedBuildSelectionInProgress
    // A Checking status no check owns ends nothing by itself; one unowned for 10 minutes ends.
    const now = Date.now()
    if (!staleChecking) {
      this.forkStaleCheckingSince = null
    } else if (this.forkStaleCheckingSince === null) {
      this.forkStaleCheckingSince = now
    } else if (now - this.forkStaleCheckingSince >= FORK_DEV_UPDATE_CHECK_INTERVAL_MS) {
      this.forkStaleCheckingSince = null
      this.userInitiatedCheck = false
      super.sendStatus({ state: 'idle' })
      repaired.push('stale-checking')
    }
    const inFlight =
      this.checkAttempts.activeId !== null ||
      this.backgroundCheckLaunchPending ||
      this.currentStatus.state === 'checking'
    if (this.autoUpdateCheckTimer === null && !inFlight) {
      const lastCheck = this._getLastUpdateCheckAt?.() ?? null
      const sinceLast = lastCheck === null ? Number.POSITIVE_INFINITY : now - lastCheck
      // The time the daily check has left; the dev cadence clamps it to 10 minutes.
      this.scheduleAutomaticUpdateCheck(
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
    if (!this.forkWatchOn || !this.areBackgroundUpdateChecksEnabled()) {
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
