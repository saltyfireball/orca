// BAD-2210 (FORK.md "Wakes with no person are limited"): two chats that mail each other, a webhook
// that reuses one chat, or a chat that sets its wait again each time can run all night with nobody
// there. Each chat takes 20 such wakes in a row (or the owner's number). Further ones are held, never
// dropped, with one Decision inbox row; a person's message in the chat lets them go and starts the
// count again. Schedules, worker reports, item mail and a person's messages are never counted. A
// worker's chat takes twice as many (BAD-2326) and its coordinator is told when it is held. Bot
// chats and coordinators with live workers are left out until the owner gives them a number.
// Keep electron out of this file.
import {
  WAKE_LIMIT_DEFAULT,
  WAKE_LIMIT_DEFAULT_TARGET,
  type ForkWakeLimitList
} from '../../../shared/fork/wake-limit'
import type { JournalWriterCommit } from '../../native-chat/agent-session-journal/writing/journal-writer-changes'
import { typedInOrcaAsStamped } from '../../bots/turns/bot-typed-in-orca'
import { notifyForkInboxSourceChanged } from '../idle-recovery/idle-recovery-sources'
import {
  pruneWakeLimitState,
  type HeldDelivery,
  type WakeChat,
  type WakeLimitState
} from './wake-limit-state'

export type WakeLimitPorts = {
  /** The bot whose chat this is. */
  botOf(sessionId: string): string | null
  coordinatesLiveWorkers(sessionId: string): boolean
  /** Whether this chat is a worker with a Task still open. */
  worksOnDispatch(sessionId: string): boolean
  tellCoordinator(worker: {
    dispatchId: string
    title: string
    count: number
    heldAt: number
  }): void
  title(sessionId: string): string
  /** Delivers the mail this chat was held from. */
  redriveMail(sessionId: string): void
  /** Starts a held delivery's run: `gone` when its automation is, `later` while something else holds it. */
  startDelivery(delivery: HeldDelivery): Promise<'started' | 'later' | 'gone'>
  save(state: WakeLimitState): Promise<void>
  now(): number
}

const RETRY_MS = 60_000
/** Workers of one Run may well write to each other a few times. */
const WORKER_FACTOR = 2
export const WAKE_LIMIT_REASON = 'Held at the wake limit:'

export class WakeLimits {
  private readonly draining = new Set<string>()
  /** The hold each worker's coordinator was told of. */
  private readonly told = new Map<string, number>()
  private readonly retries = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    readonly state: WakeLimitState,
    private readonly ports: WakeLimitPorts
  ) {
    pruneWakeLimitState(state, ports.now())
    for (const [id, chat] of state.chats) {
      if (this.nextHeld(id, chat)) {
        this.retry(id)
      }
    }
  }

  dispose(): void {
    this.retries.forEach(clearTimeout)
    this.retries.clear()
  }

  defaultLimit(): number {
    return this.state.limits.get(WAKE_LIMIT_DEFAULT_TARGET) ?? WAKE_LIMIT_DEFAULT
  }

  /** The limit of a wake into this chat, by this automation if one asked; 0 is none. */
  private limitOf(sessionId: string, automationId?: string): number {
    const { limits } = this.state
    const automation =
      automationId === undefined ? undefined : limits.get(`automation:${automationId}`)
    const own = automation === 0 ? 0 : (limits.get(`chat:${sessionId}`) ?? automation)
    if (own !== undefined) {
      return own
    }
    const bot = this.ports.botOf(sessionId)
    if (bot !== null) {
      return limits.get(`bot:${bot}`) ?? 0
    }
    if (this.ports.coordinatesLiveWorkers(sessionId)) {
      return 0
    }
    return this.defaultLimit() * (this.ports.worksOnDispatch(sessionId) ? WORKER_FACTOR : 1)
  }

  atLimit(sessionId: string, automationId?: string): boolean {
    const chat = this.state.chats.get(sessionId)
    if (!chat || chat.count === 0) {
      return false
    }
    const limit = this.limitOf(sessionId, automationId)
    return limit > 0 && chat.count >= limit
  }

  /** The chat took a wake that counts. */
  note(sessionId: string, automationId?: string): void {
    if (this.limitOf(sessionId, automationId) === 0) {
      return
    }
    const chat = this.chat(sessionId)
    chat.count += 1
    chat.at = this.ports.now()
    void this.save()
  }

  /** Something is held for this chat: one inbox row until a person lets it go. */
  hold(sessionId: string): void {
    const chat = this.chat(sessionId)
    if (chat.heldAt === undefined) {
      chat.heldAt = this.ports.now()
      void this.save()
      notifyForkInboxSourceChanged()
    }
  }

  /** Once per hold: the worker's coordinator hears that it waits. */
  tellCoordinator(sessionId: string, dispatchId: string): void {
    const chat = this.state.chats.get(sessionId)
    if (chat?.heldAt === undefined || this.told.get(dispatchId) === chat.heldAt) {
      return
    }
    this.told.set(dispatchId, chat.heldAt)
    const { count, heldAt } = chat
    this.ports.tellCoordinator({ dispatchId, title: this.title(sessionId), count, heldAt })
  }

  /** Keeps a webhook delivery for this chat; on disk once it resolves. */
  async keep(sessionId: string, delivery: HeldDelivery): Promise<void> {
    this.hold(sessionId)
    this.chat(sessionId).held.push(delivery)
    await this.save()
  }

  /** The words a held run's history row, and its sender, get. */
  reason(sessionId: string): string {
    const count = this.state.chats.get(sessionId)?.count ?? 0
    return `${WAKE_LIMIT_REASON} its chat was started ${count} times in a row by webhooks, mail or waits with no message from a person. It is kept and goes on once a person writes in that chat.`
  }

  /** A person wrote in the chat, or chose Continue: what was held goes, and the count starts again. */
  release(sessionId: string): boolean {
    const chat = this.state.chats.get(sessionId)
    if (!chat) {
      return false
    }
    const held = chat.heldAt !== undefined
    chat.count = 0
    delete chat.heldAt
    delete chat.dismissed
    if (chat.held.length === 0) {
      this.state.chats.delete(sessionId)
    }
    void this.save()
    if (held) {
      notifyForkInboxSourceChanged()
      this.ports.redriveMail(sessionId)
      void this.drain(sessionId)
    }
    return held
  }

  /** The owner's row is off; the wakes stay held. */
  dismiss(sessionId: string): boolean {
    const chat = this.state.chats.get(sessionId)
    if (chat?.heldAt === undefined || chat.dismissed) {
      return false
    }
    chat.dismissed = true
    void this.save()
    return true
  }

  /** Committed rows of a chat: a person's new message is its release. */
  seesRows(sessionId: string, commit: JournalWriterCommit | undefined): void {
    const rows = commit?.publication
    if (!rows?.insertedItemIds?.length || !this.state.chats.has(sessionId)) {
      return
    }
    const inserted = new Set(rows.insertedItemIds)
    if (
      rows.items.some(
        (item) =>
          inserted.has(item.itemId) &&
          item.body.kind === 'message' &&
          item.body.role === 'user' &&
          // Typed here or on a paired device, or by a person in the chat app this chat answers in.
          (typedInOrcaAsStamped(item) || Boolean(item.body.asker))
      )
    ) {
      this.release(sessionId)
    }
  }

  async setLimit(key: string, limit: number | null): Promise<void> {
    if (limit === null) {
      this.state.limits.delete(key)
    } else {
      this.state.limits.set(key, limit)
    }
    for (const [id, chat] of this.state.chats) {
      // A higher limit, or none, lets held wakes go; the count stands. What still waits holds again.
      if (chat.heldAt !== undefined && (!this.atLimit(id) || this.nextHeld(id, chat))) {
        delete chat.heldAt
        delete chat.dismissed
        this.ports.redriveMail(id)
        void this.drain(id)
      }
    }
    await this.save()
    notifyForkInboxSourceChanged()
  }

  list(): ForkWakeLimitList {
    return {
      defaultLimit: this.defaultLimit(),
      chats: [...this.state.chats]
        .filter(([, chat]) => chat.heldAt !== undefined)
        .map(([chatId, chat]) => ({
          chatId,
          title: this.ports.title(chatId),
          count: chat.count,
          held: true
        }))
    }
  }

  title(sessionId: string): string {
    return this.ports.title(sessionId)
  }

  /** Starts held deliveries in the order they came, one at a time, while the chat takes wakes. */
  async drain(sessionId: string): Promise<void> {
    if (this.draining.has(sessionId)) {
      return
    }
    this.draining.add(sessionId)
    try {
      for (;;) {
        const chat = this.state.chats.get(sessionId)
        const next = chat && this.nextHeld(sessionId, chat)
        if (!chat || !next) {
          if (chat && chat.held.length > 0) {
            this.hold(sessionId)
          }
          return
        }
        const outcome = await this.ports.startDelivery(next).catch((error: unknown) => {
          console.warn('[fork wake limit] a held delivery did not start', error)
          return 'later' as const
        })
        if (outcome === 'later') {
          this.retry(sessionId)
          return
        }
        // Off the list only once its run started: a stop in between starts it again, never drops it.
        chat.held = chat.held.filter((entry) => entry.id !== next.id)
        await this.save()
      }
    } finally {
      this.draining.delete(sessionId)
    }
  }

  /** The oldest held delivery its own limit lets go now. */
  private nextHeld(sessionId: string, chat: WakeChat): HeldDelivery | undefined {
    return chat.held.find((entry) => !this.atLimit(sessionId, entry.automationId))
  }

  private retry(sessionId: string): void {
    clearTimeout(this.retries.get(sessionId))
    const timer = setTimeout(() => {
      this.retries.delete(sessionId)
      void this.drain(sessionId)
    }, RETRY_MS)
    timer.unref?.()
    this.retries.set(sessionId, timer)
  }

  private chat(sessionId: string): WakeChat {
    let chat = this.state.chats.get(sessionId)
    if (!chat) {
      chat = { count: 0, at: this.ports.now(), held: [] }
      this.state.chats.set(sessionId, chat)
    }
    return chat
  }

  private save(): Promise<void> {
    return this.ports
      .save(this.state)
      .catch((error: unknown) => console.warn('[fork wake limit] could not save', error))
  }
}

/** Null: not installed (a test, or a host with no guards). `loading`: its file is being read. */
let active: WakeLimits | 'loading' | null = null

export function setForkWakeLimits(next: WakeLimits | 'loading' | null): void {
  if (active && active !== 'loading') {
    active.dispose()
  }
  active = next
}

export const forkWakeLimits = (): WakeLimits | null => (active === 'loading' ? null : active)
export const forkWakeLimitsLoading = (): boolean => active === 'loading'

/** Hook (the chat host's committed rows). */
export function forkWakeLimitSeesRows(
  sessionId: string,
  commit: JournalWriterCommit | undefined
): void {
  forkWakeLimits()?.seesRows(sessionId, commit)
}
