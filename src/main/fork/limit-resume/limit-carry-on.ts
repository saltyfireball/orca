// Limit carry-on (FORK.md, BAD-1059): what happens to a chat or worker whose turn a usage limit
// stopped, on top of the stock automatic continue at the reset. The stock sweep calls `observe` for
// every open chat each pass (10 s) with the cut it read, or null when it has none. This
//  - moves a Claude chat to another account whose usage shows room (never a token or key account
//    unless a setting allows it), so it goes on now instead of at the reset;
//  - wakes a chat whose limit has lifted when mail waits behind it and the stock continue will not
//    send (it was cancelled, or spent its tries), so mail never waits for a person to type;
//  - tells the chat's coordinator, in plain words, when it moved accounts and when it resumed;
//  - BAD-1266: tells the bot's Home chat once per stop when mail waits behind a reset far off.
// Pure of electron and of the runtime: every outside fact is a port.
import { LIMIT_RESUME_BACKOFF_CAP_MS } from '../../../shared/fork/limit-resume'
import type { LimitStopNoticeCut } from '../limit-stop/limit-stop-notice'
import {
  pausedLimitSwitchTargets,
  pickLimitSwitchTarget,
  type LimitSwitchCandidate,
  type LimitSwitchSettings
} from '../../../shared/fork/limit-carry-on'

export type LimitCarryOnCut = LimitStopNoticeCut & { turnEndedAt?: number }

export type LimitCarryOnPorts = {
  now: () => number
  settings: () => LimitSwitchSettings
  /** Claude chats only: the account moves are Claude's. */
  isClaude: (sessionId: string) => boolean
  /** The account the cut hit (null is System default); undefined when it cannot be told. */
  hitAccount: (sessionId: string) => string | null | undefined
  /** Every account on this host with what its usage shows. */
  candidates: () => Promise<LimitSwitchCandidate[]>
  accountLabel: (accountId: string | null) => string
  /** Pin the chat to the account; true when the move was made. */
  move: (sessionId: string, accountId: string | null) => Promise<boolean>
  /** Agent mail waits in the chat's queue. */
  heldMail: (sessionId: string) => Promise<boolean>
  /** The stock continue will still send for this cut. */
  stockContinues: (sessionId: string, turnItemId: string) => Promise<boolean>
  /** Send the continue message now; true when it went. */
  continueNow: (sessionId: string) => Promise<boolean>
  /** Limit resume's own settings: a limit with no reset is continued after the backoff. */
  resume: () => { enabled: boolean; backoffMinutes: number; maxTries: number }
  /** Tell the coordinator of the chat's open Dispatch, if it has one. */
  tell: (sessionId: string, text: string) => void
  chatName: (sessionId: string) => string
  /** BAD-1266: the Home chat's notice; true once this stop needs nothing more. */
  stopNotice?: (
    sessionId: string,
    cut: LimitCarryOnCut,
    hit: string | null | undefined
  ) => Promise<boolean>
}

type Seen = {
  turnItemId: string
  at: number
  switched: boolean
  woken: boolean
  /** The switch moved the chat, so it continues now and no notice is owed. */
  moved: boolean
  noticed: boolean
}

/** A chat gone from view for this long is no longer waited on for its resume notice. */
const SEEN_TTL_MS = 3 * 24 * 60 * 60_000

function clock(at: number): string {
  const date = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export class LimitCarryOn {
  private readonly seen = new Map<string, Seen>()
  /** Accounts that hit a limit of their own, and until when. Kept in memory only. */
  private readonly limitedUntil = new Map<string | null, number>()
  private readonly busy = new Set<string>()
  /** Resumes sent for a limit with no reset, in a row; each waits twice as long as the last. */
  private readonly tries = new Map<string, number>()

  constructor(private readonly ports: LimitCarryOnPorts) {}

  /** One chat's cut as the sweep read it; never throws. Resolves once its actions are done. */
  async observe(sessionId: string, cut: LimitCarryOnCut | null): Promise<void> {
    if (this.busy.has(sessionId)) {
      return
    }
    this.busy.add(sessionId)
    try {
      await (cut ? this.onCut(sessionId, cut) : this.onNoCut(sessionId))
    } catch (error) {
      console.warn('[fork-limit-carry-on] failed', sessionId, error)
    } finally {
      this.busy.delete(sessionId)
    }
  }

  private onNoCut(sessionId: string): void {
    const seen = this.seen.get(sessionId)
    if (!seen) {
      return
    }
    this.seen.delete(sessionId)
    this.tries.delete(sessionId)
    this.ports.tell(
      sessionId,
      `${this.ports.chatName(sessionId)} is working again after its usage limit. Nothing is needed from you.`
    )
  }

  private async onCut(sessionId: string, cut: LimitCarryOnCut): Promise<void> {
    const now = this.ports.now()
    for (const [id, entry] of this.seen) {
      if (now - entry.at > SEEN_TTL_MS) {
        this.seen.delete(id)
      }
    }
    let seen = this.seen.get(sessionId)
    if (seen?.turnItemId !== cut.turnItemId) {
      seen = {
        turnItemId: cut.turnItemId,
        at: now,
        switched: false,
        woken: false,
        moved: false,
        noticed: false
      }
      this.seen.set(sessionId, seen)
    }
    // Which account hit the limit is known the moment the cut is: remember it until the reset.
    const hit = this.ports.isClaude(sessionId) ? this.ports.hitAccount(sessionId) : undefined
    if (hit !== undefined && !seen.switched && cut.resetsAt !== undefined) {
      this.limitedUntil.set(hit, Math.max(this.limitedUntil.get(hit) ?? 0, cut.resetsAt))
    }
    if (!seen.switched && hit !== undefined) {
      seen.switched = true
      seen.moved = await this.switchAccount(sessionId, hit, cut)
    }
    if (!seen.noticed && !seen.moved && this.ports.stopNotice) {
      seen.noticed = await this.ports.stopNotice(sessionId, cut, hit)
    }
    if (!seen.woken && cut.resetsAt !== undefined && cut.resetsAt <= now) {
      await this.wakeForMail(sessionId, cut, seen)
    }
    if (!seen.woken && cut.resetsAt === undefined && cut.turnEndedAt !== undefined) {
      await this.wakeWithoutReset(sessionId, cut.turnItemId, cut.turnEndedAt, seen)
    }
  }

  private async switchAccount(
    sessionId: string,
    hit: string | null,
    cut: LimitCarryOnCut
  ): Promise<boolean> {
    const settings = this.ports.settings()
    if (settings.mode !== 'auto') {
      return false
    }
    const now = this.ports.now()
    const input = {
      hit,
      settings,
      now,
      candidates: (await this.ports.candidates()).map((candidate) => ({
        ...candidate,
        limitedUntil: this.limitedUntil.get(candidate.accountId)
      }))
    }
    const target = pickLimitSwitchTarget(input)
    const from = this.ports.accountLabel(hit)
    const resets = cut.resetsAt !== undefined ? ` (resets about ${clock(cut.resetsAt)})` : ''
    if (!target) {
      const paused = pausedLimitSwitchTargets(input)
      if (paused.length > 0) {
        this.ports.tell(
          sessionId,
          `${this.ports.chatName(sessionId)} hit its usage limit on ${from}${resets}. ` +
            `The other accounts with room are paused (${paused.map((c) => c.label).join(', ')}), ` +
            `so Orca does not move it and it waits for its own reset.`
        )
      }
      return false
    }
    if (!(await this.ports.move(sessionId, target.accountId))) {
      return false
    }
    this.ports.tell(
      sessionId,
      `${this.ports.chatName(sessionId)} hit its usage limit on ${from}${resets}. ` +
        `Orca moved it to ${target.label}, which has room, and continues it now. Nothing is needed from you.`
    )
    return true
  }

  /** A limit that names no reset gets no schedule from the stock continue: it is continued after the
   *  backoff, doubling each time, at most `maxTries` in a row. */
  private async wakeWithoutReset(
    sessionId: string,
    turnItemId: string,
    turnEndedAt: number,
    seen: Seen
  ): Promise<void> {
    const { enabled, backoffMinutes, maxTries } = this.ports.resume()
    const tries = this.tries.get(sessionId) ?? 0
    const wait = Math.min(backoffMinutes * 60_000 * 2 ** tries, LIMIT_RESUME_BACKOFF_CAP_MS)
    if (
      !enabled ||
      tries >= maxTries ||
      this.ports.now() < turnEndedAt + wait ||
      (await this.ports.stockContinues(sessionId, turnItemId))
    ) {
      return
    }
    seen.woken = await this.ports.continueNow(sessionId)
    if (seen.woken) {
      this.tries.set(sessionId, tries + 1)
    }
  }

  private async wakeForMail(sessionId: string, cut: LimitCarryOnCut, seen: Seen): Promise<void> {
    if (
      !(await this.ports.heldMail(sessionId)) ||
      (await this.ports.stockContinues(sessionId, cut.turnItemId))
    ) {
      return
    }
    seen.woken = await this.ports.continueNow(sessionId)
  }
}
