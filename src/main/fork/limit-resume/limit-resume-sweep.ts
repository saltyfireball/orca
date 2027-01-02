// Limit resume (FORK.md, SLRM-2309): the terminal agent sweep. Each pass reads the bottom of the
// screen of every Claude Code and Codex terminal agent on this host that is not busy, parks the
// ones stopped on a usage limit, and at the reset (plus a delay) or after a backoff wait types the
// resume message, through the same guarded send idle recovery uses. It sees the world only
// through `LimitResumePorts`, so tests run it without a runtime. Keep electron out of this file.
import {
  limitResumeAt,
  type LimitResumeEntry,
  type LimitResumeSettings
} from '../../../shared/fork/limit-resume'
import { readLimitScreen } from '../../../shared/fork/limit-resume-parse'
import type { ForkLimitsActionOutcome } from '../../../shared/fork/limit-resume-wire'
import { USAGE_LIMIT_CONTINUE_CHAIN_LIMIT } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { LimitResumeMemo, LimitResumeMemos, LimitResumeStop } from './limit-resume-memos'
import { passedReset, screenNamesReset } from './terminal-late-reset'
import { usageLimitRetryAt } from './usage-limit-retry-at'

/** A row reported working with no update for this long may be stuck on a limit message. */
export const LIMIT_RESUME_STALE_WORKING_MS = 2 * 60_000
/** A memo of a pane that is gone is dropped after this. */
const MEMO_KEEP_MS = 24 * 60 * 60_000
/** A refused turn ends at once: one that runs this long was let through, so its next limit is new. */
const LET_THROUGH_MS = 10 * 60_000

export type LimitResumeTerminalRow = {
  paneKey: string
  worktreeId: string | null
  agent: string
  title: string
  working: boolean
  updatedAt: number
  stateStartedAt?: number
  /** When the agent's own hook said its last turn ended on a usage limit. */
  limitedAt?: number
}

export type LimitResumeSendOutcome = 'sent' | 'refused' | 'unknown'

export type LimitResumePorts = {
  rows: () => Promise<readonly LimitResumeTerminalRow[]>
  /** The screen top to bottom, or null when the pane has no live, readable terminal. */
  screen: (paneKey: string) => Promise<readonly string[] | null>
  /** Why nothing may be typed now (a draft, a dialog, a turn), or null. With `untouchedSince`,
   *  keys typed there after that time refuse it too. */
  refusal: (paneKey: string, untouchedSince?: number) => Promise<string | null>
  send: (
    paneKey: string,
    agent: string,
    text: string,
    untouchedSince?: number
  ) => Promise<LimitResumeSendOutcome>
  /** Esc to the Codex model-switch menu, which keeps the current model. */
  dismissSwitchPrompt: (paneKey: string, agent: string) => Promise<LimitResumeSendOutcome>
}

type Park = Omit<LimitResumeEntry, 'id' | 'kind' | 'maxTries'> & {
  occurrences: number
  detectedAt: number
  lateRefusals: number
}

type LimitRead = {
  line: string
  occurrences: number
  resetsAt: number | null
  /** The refusal of a resume, past the reset that resume answered. */
  late: boolean
}

export type LimitResumeSweepDeps = {
  ports: LimitResumePorts
  memos: LimitResumeMemos
  /** Called after a pass or an action changed a memo. */
  saveMemos: () => Promise<void>
  now: () => number
  timeZone?: string
}

const isStop = (
  stop: LimitResumeStop | undefined,
  line: string,
  occurrences: number
): stop is LimitResumeStop => stop?.line === line && stop.occurrences === occurrences

/** A full screen scrolls an old line off as the same one is printed again, so the count alone can
 *  miss a new stop: the agent's hook, or the stop already noted, says it is one. */
const answered = (
  memo: LimitResumeMemo | undefined,
  line: string,
  occurrences: number,
  limitedAt = 0
): boolean =>
  memo?.answeredLine === line &&
  occurrences <= (memo.answeredOccurrences ?? 0) &&
  (memo.cancelled === true ||
    !(
      isStop(memo.stop, line.slice(0, 1000), occurrences) ||
      limitedAt > (memo.resumedAt ?? Infinity)
    ))

/** Tries a late refusal gets in all: the native chats' five, or fewer when the setting says so. */
const lateTries = (settings: Pick<LimitResumeSettings, 'maxTries'>): number =>
  Math.min(USAGE_LIMIT_CONTINUE_CHAIN_LIMIT, settings.maxTries)

export class LimitResumeSweep {
  private readonly parks = new Map<string, Park>()
  /** Panes whose model-switch menu was dismissed, by the row's update time then. */
  private readonly dismissed = new Map<string, number>()
  /** Panes seen working since their last resume: the next limit-free ending ends the streak. */
  private readonly worked = new Set<string>()
  private dirty = false

  constructor(private readonly deps: LimitResumeSweepDeps) {}

  entries(settings: Pick<LimitResumeSettings, 'maxTries'>): LimitResumeEntry[] {
    return [...this.parks.values()].map((park) => ({
      id: park.paneKey,
      kind: 'terminal',
      maxTries: park.lateRefusals ? lateTries(settings) : settings.maxTries,
      paneKey: park.paneKey,
      worktreeId: park.worktreeId,
      agent: park.agent,
      title: park.title,
      resetsAt: park.resetsAt,
      resumeAt: park.resumeAt,
      tries: park.lateRefusals || park.tries,
      state: park.state,
      line: park.line
    }))
  }

  /** The reset a pane's last resume answered, once passed: what its agent's hook is read against. */
  passedReset(paneKey: string, at: number): number | undefined {
    return passedReset(this.deps.memos.get(paneKey), at)
  }

  /** Forgets every park; nothing is sent while the feature is off. */
  clear(): void {
    this.parks.clear()
  }

  /** One pass. Resolves true when some agent is parked or was just resumed, which may be refused at
   *  once (the timer keeps its base cadence). */
  async pass(settings: LimitResumeSettings): Promise<boolean> {
    const now = this.deps.now()
    const rows = await this.deps.ports.rows()
    let resumed = false
    const present = new Set(rows.map((row) => row.paneKey))
    for (const paneKey of this.parks.keys()) {
      if (!present.has(paneKey)) {
        this.parks.delete(paneKey)
      }
    }
    for (const [paneKey, memo] of this.deps.memos) {
      // A weekly stop outlasts a day: its reading is kept until a day after its reset.
      const keptFrom = Math.max(memo.at, memo.stop?.resetsAt ?? 0)
      if (!present.has(paneKey) && now - keptFrom > MEMO_KEEP_MS) {
        this.deps.memos.delete(paneKey)
        this.dirty = true
      }
    }
    for (const row of rows) {
      if (row.working && now - row.updatedAt < LIMIT_RESUME_STALE_WORKING_MS) {
        if (this.deps.memos.get(row.paneKey)?.resumedAt !== undefined) {
          this.worked.add(row.paneKey)
        }
        if (now - (row.stateStartedAt ?? now) > LET_THROUGH_MS) {
          this.forgetAnsweredReset(row.paneKey)
        }
        this.dropStop(row.paneKey)
        continue
      }
      resumed = (await this.look(row, settings, now)) || resumed
    }
    await this.flush()
    return resumed || this.parks.size > 0
  }

  /** True when it told the agent to go on. */
  private async look(
    row: LimitResumeTerminalRow,
    settings: LimitResumeSettings,
    now: number
  ): Promise<boolean> {
    const screen = await this.deps.ports.screen(row.paneKey)
    if (!screen) {
      return false
    }
    const read = readLimitScreen(screen, now, this.deps.timeZone)
    const memo = this.deps.memos.get(row.paneKey)
    if (read.kind === 'codex-switch-prompt') {
      this.parks.delete(row.paneKey)
      if (
        settings.codexSwitchPrompt === 'dismiss' &&
        row.agent === 'codex' &&
        this.dismissed.get(row.paneKey) !== row.updatedAt
      ) {
        this.dismissed.set(row.paneKey, row.updatedAt)
        if ((await this.deps.ports.dismissSwitchPrompt(row.paneKey, row.agent)) === 'refused') {
          // No key went in, so this menu is still to be answered on a later pass.
          this.dismissed.delete(row.paneKey)
        }
      }
      return false
    }
    if (read.kind === 'none' || read.selfContinue) {
      // Only a stop seen since the start: a restored pane can be blank before its screen is back.
      if (this.parks.delete(row.paneKey)) {
        this.dropStop(row.paneKey)
      }
      // A turn that ended after the last resume, without a limit: the streak is over.
      if (read.kind === 'none' && memo?.resumedAt !== undefined && this.worked.has(row.paneKey)) {
        this.endStreak(row.paneKey, null)
      }
      return false
    }
    const passed = passedReset(memo, now)
    const late = passed !== undefined && screenNamesReset(screen, passed, this.deps.timeZone)
    const limit: LimitRead = { ...read, resetsAt: late ? passed : read.resetsAt, late }
    if (answered(memo, read.line, read.occurrences, row.limitedAt)) {
      // The answered stop is still on screen, but the agent worked since and stopped again
      // without a new limit: the streak is over, and that stop stays answered.
      if (memo && !memo.cancelled && this.worked.has(row.paneKey) && !row.working) {
        this.endStreak(row.paneKey, memo)
      }
      if (memo?.cancelled) {
        this.park(row, limit, memo, settings, now, 'cancelled')
      } else {
        this.parks.delete(row.paneKey)
      }
      return false
    }
    const park = this.park(row, limit, memo, settings, now)
    if ((park.state === 'parked' || park.state === 'held') && now >= park.resumeAt) {
      return (await this.resume(park, settings, false)) !== 'refused'
    }
    return false
  }

  private forgetAnsweredReset(paneKey: string): void {
    const memo = this.deps.memos.get(paneKey)
    if (memo?.answeredResetsAt === undefined) {
      return
    }
    const { answeredResetsAt: _reset, lateRefusals: _late, ...rest } = memo
    this.deps.memos.set(paneKey, rest)
    this.dirty = true
  }

  private endStreak(paneKey: string, memo: LimitResumeMemo | null): void {
    this.worked.delete(paneKey)
    if (memo) {
      const next: LimitResumeMemo = { ...memo, tries: 0, at: this.deps.now() }
      delete next.resumedAt
      delete next.answeredResetsAt
      delete next.lateRefusals
      this.deps.memos.set(paneKey, next)
    } else {
      this.deps.memos.delete(paneKey)
    }
    this.dirty = true
  }

  private dropStop(paneKey: string): void {
    const memo = this.deps.memos.get(paneKey)
    if (!memo?.stop) {
      return
    }
    const { stop: _gone, ...rest } = memo
    if (rest.tries === 0 && rest.answeredLine === undefined) {
      this.deps.memos.delete(paneKey)
    } else {
      this.deps.memos.set(paneKey, rest)
    }
    this.dirty = true
  }

  private park(
    row: LimitResumeTerminalRow,
    read: LimitRead,
    memo: LimitResumeMemo | undefined,
    settings: LimitResumeSettings,
    now: number,
    forced?: 'cancelled'
  ): Park {
    const tries = memo?.tries ?? 0
    const existing = this.parks.get(row.paneKey)
    const line = read.line.slice(0, 1000)
    // "Try again in 2 hours" counts from when it was printed: keep the first reading, over a restart
    // too (BAD-2267).
    const isThis = (stop: LimitResumeStop | undefined): stop is LimitResumeStop =>
      isStop(stop, line, read.occurrences)
    const first = isThis(existing) ? existing : isThis(memo?.stop) ? memo?.stop : undefined
    const detectedAt = first?.detectedAt ?? now
    const resetsAt = first ? first.resetsAt : read.resetsAt
    const lateRefusals =
      (first ? first.lateRefusals : read.late ? (memo?.lateRefusals ?? 0) + 1 : 0) ?? 0
    const used = lateRefusals ? lateRefusals >= lateTries(settings) : tries >= settings.maxTries
    if (!isThis(memo?.stop)) {
      const stop: LimitResumeStop = {
        line,
        occurrences: read.occurrences,
        resetsAt,
        detectedAt,
        ...(lateRefusals ? { lateRefusals } : {})
      }
      this.deps.memos.set(row.paneKey, { ...(memo ?? { tries: 0 }), stop, at: now })
      this.dirty = true
    }
    const park: Park = {
      paneKey: row.paneKey,
      worktreeId: row.worktreeId,
      agent: row.agent,
      title: row.title,
      line,
      occurrences: read.occurrences,
      resetsAt,
      detectedAt,
      tries,
      lateRefusals,
      resumeAt: lateRefusals
        ? usageLimitRetryAt({ count: lateRefusals, at: detectedAt })
        : limitResumeAt({ resetsAt, detectedAt, tries }, settings),
      state:
        forced ??
        (used ? 'exhausted' : first === existing && existing?.state === 'held' ? 'held' : 'parked')
    }
    this.parks.set(row.paneKey, park)
    return park
  }

  /** Types the message. The memo is written before the send, so a crash still counts the try. */
  private async resume(
    park: Park,
    settings: LimitResumeSettings,
    manual: boolean
  ): Promise<LimitResumeSendOutcome> {
    const untouchedSince = settings.holdWhileTyping ? park.detectedAt : undefined
    const refusal = await this.deps.ports.refusal(park.paneKey, untouchedSince)
    if (refusal) {
      park.state = 'held'
      return 'refused'
    }
    const before = this.deps.memos.get(park.paneKey)
    const now = this.deps.now()
    // A late refusal is a retry of the resume before it, not one more in the streak.
    const counted = manual || park.lateRefusals > 0 ? 0 : 1
    const lateRefusals = Math.max(0, park.lateRefusals - (manual ? 1 : 0))
    this.deps.memos.set(park.paneKey, {
      tries: (before?.tries ?? 0) + counted,
      answeredLine: park.line,
      answeredOccurrences: park.occurrences,
      ...(park.resetsAt === null ? {} : { answeredResetsAt: park.resetsAt }),
      ...(lateRefusals ? { lateRefusals } : {}),
      resumedAt: now,
      at: now
    })
    this.worked.delete(park.paneKey)
    this.dirty = true
    await this.flush()
    const outcome = await this.deps.ports.send(
      park.paneKey,
      park.agent,
      settings.message,
      untouchedSince
    )
    if (outcome === 'refused') {
      // Nothing left: give the try back and wait for the next pass.
      if (before) {
        this.deps.memos.set(park.paneKey, before)
      } else {
        this.deps.memos.delete(park.paneKey)
      }
      park.state = 'held'
    } else {
      this.parks.delete(park.paneKey)
    }
    this.dirty = true
    await this.flush()
    return outcome
  }

  /** `orca limits resume-now`: resume a parked agent before its time; not counted as a try. */
  async resumeNow(
    paneKey: string,
    settings: LimitResumeSettings
  ): Promise<ForkLimitsActionOutcome> {
    const park = this.parks.get(paneKey)
    return park ? this.resume(park, settings, true) : 'refused'
  }

  /** `orca limits cancel`: leave this stop to the user. */
  async cancel(paneKey: string): Promise<boolean> {
    const park = this.parks.get(paneKey)
    if (!park) {
      return false
    }
    park.state = 'cancelled'
    this.deps.memos.set(paneKey, {
      ...(this.deps.memos.get(paneKey) ?? { tries: 0 }),
      answeredLine: park.line,
      answeredOccurrences: park.occurrences,
      cancelled: true,
      at: this.deps.now()
    })
    this.dirty = true
    await this.flush()
    return true
  }

  private async flush(): Promise<void> {
    if (!this.dirty) {
      return
    }
    this.dirty = false
    await this.deps.saveMemos().catch((error: unknown) => {
      console.warn('[fork-limit-resume] could not save its state', error)
    })
  }
}
