// Limit stops (FORK.md, BAD-1266): a chat stopped at its usage limit with a reset more than an hour
// off does not hold mail unseen. Once mail waits behind it, the bot's Home chat gets one notice per
// stop: which chat, which limit, when it resets, how many messages wait and the command that
// continues it; for a model's own limit, also the other subscription accounts here that may have
// room. Orca never moves the chat for this notice. Pure of electron and of the runtime.
import {
  forkLimitStopNotice,
  LIMIT_STOP_NOTICE_MIN_WAIT_MS,
  type LimitStopAlternative
} from '../../../shared/fork/limit-stop'
import type { LimitSwitchCandidate } from '../../../shared/fork/limit-carry-on'
import type { AgentSessionUsageLimitWindow } from '../../../shared/agent-session/failures/agent-session-usage-limit'

export type LimitStopNoticeCut = {
  turnItemId: string
  resetsAt?: number
  window?: AgentSessionUsageLimitWindow
  limitText?: string
}

export type LimitStopNoticePorts = {
  now: () => number
  /** Messages waiting in the chat's queue behind its stopped turn. */
  heldMail: (sessionId: string) => Promise<number>
  /** When Orca continues this cut by itself; null when it will not. */
  continuesAt: (sessionId: string, cut: LimitStopNoticeCut) => number | null
  isClaude: (sessionId: string) => boolean
  /** Every Claude account on this host with what its usage shows. */
  candidates: () => Promise<LimitSwitchCandidate[]>
  /** The session of the Home chat of the bot whose chat this is; null when it is no bot's. */
  home: (sessionId: string) => Promise<string | null>
  /** The id commands take for the chat (its /clear root). */
  rootOf: (sessionId: string) => string
  chatName: (sessionId: string) => string
  mail: (homeSessionId: string, notice: { subject: string; body: string }) => void
}

/** Subscription accounts other than the one the limit hit that may have room: never an API key
 *  (it bills per use), never one whose usage shows it spent, never one the owner paused. */
export function limitStopAlternatives(
  candidates: readonly LimitSwitchCandidate[],
  hit: string | null | undefined
): LimitStopAlternative[] {
  return candidates
    .filter(
      (candidate) =>
        candidate.kind !== 'api-key' &&
        candidate.usage !== 'spent' &&
        candidate.paused !== true &&
        (hit === undefined || candidate.accountId !== hit)
    )
    .map(({ accountId, label, usage }) => ({
      accountId,
      label,
      usage: usage === 'room' ? 'room' : 'unknown'
    }))
}

export class LimitStopNotice {
  constructor(private readonly ports: LimitStopNoticePorts) {}

  /** True once this stop needs nothing more (told, or no Home chat to tell); false to ask again. */
  async consider(
    sessionId: string,
    cut: LimitStopNoticeCut,
    hit: string | null | undefined
  ): Promise<boolean> {
    const now = this.ports.now()
    if (cut.resetsAt === undefined || cut.resetsAt - now <= LIMIT_STOP_NOTICE_MIN_WAIT_MS) {
      return false
    }
    const held = await this.ports.heldMail(sessionId)
    if (held === 0) {
      return false
    }
    // A model's own limit: another account's same model may have room, so the wait need not be long.
    const alternatives =
      cut.window === 'weeklyModel' && this.ports.isClaude(sessionId)
        ? limitStopAlternatives(await this.ports.candidates(), hit)
        : []
    const home = await this.ports.home(sessionId)
    // The Home chat itself stopped: a notice would wait behind the same limit.
    if (!home || home === sessionId) {
      return true
    }
    this.ports.mail(
      home,
      forkLimitStopNotice({
        chatName: this.ports.chatName(sessionId),
        sessionId: this.ports.rootOf(sessionId),
        stop: {
          text: cut.limitText ?? null,
          window: cut.window ?? null,
          resetsAt: cut.resetsAt,
          continuesAt: this.ports.continuesAt(sessionId, cut),
          heldMessages: held
        },
        alternatives,
        now
      })
    )
    return true
  }
}
