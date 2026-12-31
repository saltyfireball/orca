// Holds a quit, restart or update install while native chats are busy, then lets it through.
// Every failure here fails open: a broken guard must never trap the user in the app.
import type {
  RestartGuardDeps,
  RestartGuardDecision,
  RestartGuardKind,
  RestartGuardProgress,
  RestartGuardRequestResult,
  RestartGuardSource,
  RestartGuardWaitEnd,
  BeforeQuitSignals
} from './restart-guard-types'
import type { BusyChat } from './busy-chats'
import { FORK_SCHEDULE_UPDATE_HOLD_MS } from '../chat-schedules/schedule-holds'

export type * from './restart-guard-types'

export const RESTART_GUARD_POLL_MS = 2000
// Long enough for a relaunch's cleanup to reach before-quit, short enough not to bypass a later quit.
export const RESTART_GUARD_APPROVAL_MS = 2 * 60 * 1000

type Proceed = () => unknown
type Intent = { kind: RestartGuardKind; proceed: Proceed }

type Waiting = Intent & {
  seen: Set<string>
  remaining: BusyChat[]
  cancelTimer: () => void
  cap: Cap
  since: number
}
/** BAD-1335: a remote-started install goes ahead at this time even with chats still busy. */
type Cap = { at: number; minutes: number } | null

/** A chat waiting on the user's answer is listed but never holds a "when idle" wait. BAD-2314: a
 *  schedule holds it too, for at most FORK_SCHEDULE_UPDATE_HOLD_MS. */
function holdsWait(chat: BusyChat, waitedMs = 0): boolean {
  return (
    (chat.activity.kind !== 'question' && chat.activity.kind !== 'schedule') ||
    (!!chat.schedules?.length && waitedMs < FORK_SCHEDULE_UPDATE_HOLD_MS)
  )
}

export class RestartGuard {
  private prompting = false
  private waiting: Waiting | null = null
  private approvedAt: number | null = null

  constructor(private readonly deps: RestartGuardDeps) {}

  getProgress(): RestartGuardProgress | null {
    return this.waiting ? this.progressOf(this.waiting, this.waiting.kind) : null
  }

  /** Synchronous before-quit verdict; on 'hold' the caller must preventDefault. */
  onBeforeQuit(signals: BeforeQuitSignals): 'pass' | 'hold' {
    try {
      if (signals.defaultPrevented || signals.systemShutdown || signals.committedElsewhere) {
        return 'pass'
      }
      if (this.isApproved()) {
        return 'pass'
      }
      if (this.prompting) {
        this.bringForward()
        return 'hold'
      }
      if (!this.waiting && this.readBusy('quit').length === 0) {
        return 'pass'
      }
      const quit = this.deps.quitApp
      void this.request('quit', quit)
        .then((result) => {
          if (result === 'proceed') {
            quit()
          }
        })
        .catch((error: unknown) => {
          this.deps.onError(error)
          this.approve()
          quit()
        })
      return 'hold'
    } catch (error) {
      this.deps.onError(error)
      return 'pass'
    }
  }

  /**
   * 'proceed' means the caller goes ahead now. 'waiting' means the guard runs `proceed` itself
   * once every busy chat is idle. 'cancelled' means nothing happens.
   */
  async request(kind: RestartGuardKind, proceed: Proceed): Promise<RestartGuardRequestResult> {
    if (this.prompting) {
      this.decide({ kind, busy: [], outcome: 'skipped', reason: 'dialog-open' })
      this.bringForward()
      return 'cancelled'
    }
    if (this.waiting) {
      this.decide({
        kind,
        busy: this.waiting.remaining,
        outcome: 'shown',
        reason: 'already-waiting'
      })
      return this.askAboutWaiting({ kind, proceed })
    }
    if (this.isApproved()) {
      this.decide({ kind, busy: [], outcome: 'skipped', reason: 'approved' })
      return 'proceed'
    }
    const busy = this.readBusy(kind)
    if (busy.length === 0) {
      this.decide({ kind, busy, outcome: 'skipped', reason: 'no-busy' })
      this.approve()
      return 'proceed'
    }
    this.decide({ kind, busy, outcome: 'shown', reason: 'busy' })
    const choice = await this.ask(() => this.deps.askBeforeRestart(kind, busy), 'now')
    if (choice === 'now') {
      this.approve()
      return 'proceed'
    }
    if (choice === 'wait') {
      return this.startWaiting({ kind, proceed }, busy, null)
    }
    return 'cancelled'
  }

  /**
   * "Restart when idle" picked up front (update menu item, automatic or remote install).
   * `capMinutes` (BAD-1335, a remote install's): after that long the install goes ahead anyway.
   */
  whenIdle(kind: RestartGuardKind, proceed: Proceed, source?: RestartGuardSource, capMinutes = 0) {
    const from = source ? { source } : {}
    const busy = this.prompting || this.waiting ? null : this.readBusy(kind)
    if (!busy) {
      const reason = this.prompting ? 'dialog-open' : 'already-waiting'
      const remaining = this.waiting?.remaining ?? []
      this.decide({ kind, busy: remaining, outcome: 'skipped', reason, ...from })
      // A remote ask that joins an update wait started here caps it as its own wait would be.
      if (this.waiting?.kind === kind && !this.waiting.cap) {
        this.waiting.cap = this.capOf(capMinutes)
      }
      return 'cancelled'
    }
    const result = this.startWaiting({ kind, proceed }, busy, this.capOf(capMinutes))
    const reason = result === 'waiting' ? 'when-idle' : busy.length ? 'only-questions' : 'no-busy'
    const outcome = result === 'waiting' ? 'waiting' : 'skipped'
    this.decide({ kind, busy, outcome, reason, ...from })
    if (result === 'proceed') {
      this.run(proceed)
    }
    return result
  }

  /**
   * Shows the waiting status: keep waiting, go now or stop waiting. `intent` is the request that
   * opened it; Now carries out that latest intent (Cmd-Q during a restart wait quits).
   */
  async askAboutWaiting(intent?: Intent): Promise<RestartGuardRequestResult> {
    const waiting = this.waiting
    if (!waiting || this.prompting) {
      return 'cancelled'
    }
    const kind = intent?.kind ?? waiting.kind
    const choice = await this.ask(
      () => this.deps.askWhileWaiting(this.progressOf(waiting, kind)),
      'now'
    )
    // The wait may have finished while the dialog was open.
    if (this.waiting !== waiting) {
      return 'cancelled'
    }
    if (choice === 'now') {
      this.goNow(waiting, (intent ?? waiting).proceed)
    } else if (choice === 'stop') {
      this.endWaiting(waiting, 'stopped')
    }
    return 'cancelled'
  }

  /**
   * The waiting dialog's Now and Stop Waiting without the dialog, for the update card
   * (SLRM-1569). Ignored while a guard dialog is open, which is brought forward instead.
   */
  resolveWaiting(choice: 'now' | 'stop'): void {
    const waiting = this.waiting
    if (!waiting) {
      return
    }
    if (this.prompting) {
      this.bringForward()
      return
    }
    if (choice === 'now') {
      this.goNow(waiting, waiting.proceed)
    } else {
      this.endWaiting(waiting, 'stopped')
    }
  }

  /**
   * BAD-1335: Restart Now or Stop Waiting from a phone or paired client, for an update wait only.
   * False when there is none, or a guard dialog is open here (it decides first).
   */
  resolveRemote(choice: 'now' | 'stop'): boolean {
    const waiting = this.waiting
    if (!waiting || waiting.kind !== 'update' || this.prompting) {
      return false
    }
    this.decide({
      kind: waiting.kind,
      busy: waiting.remaining,
      outcome: 'ended',
      reason: choice === 'now' ? 'remote-now' : 'remote-stop',
      source: 'remote'
    })
    this.resolveWaiting(choice)
    return true
  }

  stopWaiting(): void {
    if (this.waiting) {
      this.endWaiting(this.waiting, 'stopped')
    }
  }

  private goNow(waiting: Waiting, proceed: Proceed): void {
    this.endWaiting(waiting, 'proceeded')
    this.approve()
    this.run(proceed)
  }

  private endWaiting(waiting: Waiting, end: RestartGuardWaitEnd): void {
    if (this.waiting !== waiting) {
      return
    }
    waiting.cancelTimer()
    this.waiting = null
    this.deps.onProgress(null)
    try {
      this.deps.onWaitEnded?.(waiting.kind, end)
    } catch (error) {
      this.deps.onError(error)
    }
  }

  private async ask<T>(show: () => Promise<T>, onFailure: T): Promise<T> {
    this.prompting = true
    try {
      this.bringForward()
      return await show()
    } catch (error) {
      this.deps.onError(error)
      return onFailure
    } finally {
      this.prompting = false
    }
  }

  private capOf(minutes: number): Cap {
    return minutes > 0 ? { at: this.deps.now() + minutes * 60_000, minutes } : null
  }

  private startWaiting(intent: Intent, busy: BusyChat[], cap: Cap): RestartGuardRequestResult {
    const blocking = busy.filter((chat) => holdsWait(chat))
    // Nothing to wait for: the caller goes ahead, as with no busy chats at all.
    if (blocking.length === 0) {
      this.approve()
      return 'proceed'
    }
    const waiting: Waiting = {
      ...intent,
      seen: new Set(blocking.map((chat) => chat.sessionId)),
      remaining: blocking,
      cancelTimer: () => {},
      cap,
      since: this.deps.now()
    }
    this.waiting = waiting
    this.deps.onProgress(this.progressOf(waiting, waiting.kind))
    this.scheduleCheck(waiting)
    return 'waiting'
  }

  private scheduleCheck(waiting: Waiting): void {
    waiting.cancelTimer = this.deps.schedule(() => this.check(waiting), RESTART_GUARD_POLL_MS)
  }

  private check(waiting: Waiting): void {
    if (this.waiting !== waiting) {
      return
    }
    const waitedMs = this.deps.now() - waiting.since
    const busy = this.readBusy(waiting.kind)
    const blocking = busy.filter((chat) => holdsWait(chat, waitedMs))
    if (blocking.length === 0) {
      const ending = busy.filter((chat) => holdsWait(chat))
      if (ending.length > 0) {
        this.decide({
          kind: waiting.kind,
          busy: ending,
          outcome: 'ended',
          reason: 'schedule-capped',
          capMinutes: FORK_SCHEDULE_UPDATE_HOLD_MS / 60_000
        })
      }
      this.goNow(waiting, waiting.proceed)
      return
    }
    if (waiting.cap && this.deps.now() >= waiting.cap.at) {
      this.decide({
        kind: waiting.kind,
        busy: blocking,
        outcome: 'ended',
        reason: 'capped',
        source: 'remote',
        capMinutes: waiting.cap.minutes
      })
      this.goNow(waiting, waiting.proceed)
      return
    }
    // A chat that starts working mid-wait joins the list; the restart waits for it too.
    for (const chat of blocking) {
      waiting.seen.add(chat.sessionId)
    }
    waiting.remaining = blocking
    this.deps.onProgress(this.progressOf(waiting, waiting.kind))
    this.scheduleCheck(waiting)
  }

  private readBusy(kind: RestartGuardKind): BusyChat[] {
    try {
      return this.deps.readBusyChats(kind)
    } catch (error) {
      this.deps.onError(error)
      return []
    }
  }

  private decide(decision: RestartGuardDecision): void {
    try {
      this.deps.onDecision?.(decision)
    } catch (error) {
      this.deps.onError(error)
    }
  }

  private bringForward(): void {
    try {
      this.deps.bringForward()
    } catch (error) {
      this.deps.onError(error)
    }
  }

  private run(proceed: Proceed): void {
    void Promise.resolve()
      .then(proceed)
      .catch((error: unknown) => this.deps.onError(error))
  }

  private approve(): void {
    this.approvedAt = this.deps.now()
  }

  private isApproved(): boolean {
    return this.approvedAt !== null && this.deps.now() - this.approvedAt < RESTART_GUARD_APPROVAL_MS
  }

  private progressOf(waiting: Waiting, kind: RestartGuardKind): RestartGuardProgress {
    return { kind, total: waiting.seen.size, remaining: waiting.remaining }
  }
}
