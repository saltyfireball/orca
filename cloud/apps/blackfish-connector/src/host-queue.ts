// One Durable Object per host: its current hello (and so its rules), and its deliveries, kept until
// the host says each is done. Polls are held here until there is something to hand out.
import { DurableObject } from 'cloudflare:workers'
import { CONNECTOR_LIMITS } from '../../../packages/connector-contract/src/connector-limits'
import type { ConnectorHelloRequest } from '../../../packages/connector-contract/src/hello-messages'
import {
  matchesTrigger,
  type ConnectorEventTrigger,
  type ConnectorTrigger
} from '../../../packages/connector-contract/src/trigger-messages'
import type { ConnectorAcksRequest } from '../../../packages/connector-contract/src/delivery-messages'
import type { Env } from './env'
import type { RoutedEvent } from './events'

// What this cloud takes beyond the contract version (hello-messages.ts CONNECTOR_CLOUD_FEATURES).
// Only what is served here is listed, so a machine never sends what nothing reads.
export const BLACKFISH_CLOUD_FEATURES = [
  // BAD-1893: bot shares (share-messages.ts).
  'bots.shares',
  'refs',
  'triggers.people',
  'triggers.github2',
  'triggers.workflows',
  'triggers.except',
  'triggers.own'
]

// The kind a held message's delivery is queued under, so its done marks the sender's state.
export const SHARE_SEND = 'share_send'

// A delivery never received is dropped this long after its deadline.
const UNRECEIVED_KEEP_MS = 7 * 24 * 60 * 60 * 1000
const MIN_WAIT_MS = 5 * 60 * 1000

export type PollAnswer =
  | { status: 200; body: unknown }
  | { status: 409; body: { error: 'hello_required' } }

type Hello = {
  rev: number
  features: string[]
  sources: string[]
  triggers: ConnectorTrigger[]
}

export class HostQueue extends DurableObject<Env> {
  private readonly sql: SqlStorage
  private readonly waiters = new Set<() => void>()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS deliveries (
      id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      body TEXT NOT NULL,
      conversation TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      sent_at INTEGER,
      sent_rev INTEGER,
      received INTEGER NOT NULL DEFAULT 0,
      event_key TEXT NOT NULL,
      trigger_id TEXT NOT NULL,
      UNIQUE (event_key, trigger_id)
    )`)
  }

  private meta(key: string): string | null {
    const rows = this.sql.exec<{ v: string }>('SELECT v FROM meta WHERE k = ?', key).toArray()
    return rows[0]?.v ?? null
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', key, value)
  }

  private hello(): Hello | null {
    const saved = this.meta('hello')
    return saved ? (JSON.parse(saved) as Hello) : null
  }

  private wakeWaiters(): void {
    for (const wake of this.waiters) {
      wake()
    }
    this.waiters.clear()
  }

  /** Takes a hello: a revision above every earlier one, and its rules replace the last. */
  async sayHello(request: ConnectorHelloRequest): Promise<{ helloRev: number; features: string[] }> {
    const rev = Number(this.meta('rev') ?? '0') + 1
    const hello: Hello = {
      rev,
      features: request.features,
      sources: request.sources,
      triggers: request.triggers ?? []
    }
    this.setMeta('rev', String(rev))
    this.setMeta('hello', JSON.stringify(hello))
    // The first poll under it lists what was received and never done.
    this.setMeta('unsettledOwed', '1')
    this.wakeWaiters()
    return { helloRev: rev, features: BLACKFISH_CLOUD_FEATURES }
  }

  /** Whether `rev` is this host's current hello. */
  async isCurrent(rev: number): Promise<boolean> {
    return this.hello()?.rev === rev
  }

  /** Deliveries to hand out under `rev`, held up to holdMs while there are none. */
  async poll(rev: number, holdMs: number): Promise<PollAnswer> {
    if (!(await this.isCurrent(rev))) {
      return { status: 409, body: { error: 'hello_required' } }
    }
    this.setMeta('polledAt', String(Date.now()))
    this.sql.exec('DELETE FROM deliveries WHERE received = 0 AND expires_at < ?', Date.now() - UNRECEIVED_KEEP_MS)
    let unsettled: { deliveryId: string; conversation: unknown }[] | undefined
    if (this.meta('unsettledOwed') === '1') {
      this.setMeta('unsettledOwed', '0')
      unsettled = this.sql
        .exec<{ id: string; conversation: string }>('SELECT id, conversation FROM deliveries WHERE received = 1 ORDER BY seq')
        .toArray()
        .map((row) => ({ deliveryId: row.id, conversation: JSON.parse(row.conversation) as unknown }))
    }
    let ready = this.ready(rev)
    if (ready.length === 0 && !unsettled?.length && holdMs > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.waiters.delete(done)
          resolve()
        }, holdMs)
        const done = () => {
          clearTimeout(timer)
          resolve()
        }
        this.waiters.add(done)
      })
      if (!(await this.isCurrent(rev))) {
        return { status: 409, body: { error: 'hello_required' } }
      }
      ready = this.ready(rev)
    }
    const now = Date.now()
    for (const row of ready) {
      this.sql.exec('UPDATE deliveries SET sent_at = ?, sent_rev = ? WHERE id = ?', now, rev, row.id)
    }
    return {
      status: 200,
      body: {
        v: 1,
        serverNow: Date.now(),
        holdMs,
        ...(unsettled ? { unsettled } : {}),
        deliveries: ready.map((row) => JSON.parse(row.body) as unknown)
      }
    }
  }

  // Not received: never handed out under this hello, or handed out over a lease ago.
  private ready(rev: number): { id: string; body: string }[] {
    return this.sql
      .exec<{ id: string; body: string }>(
        `SELECT id, body FROM deliveries
         WHERE received = 0 AND (sent_rev IS NULL OR sent_rev != ? OR sent_at < ?)
         ORDER BY seq LIMIT ?`,
        rev,
        Date.now() - CONNECTOR_LIMITS.leaseMs,
        CONNECTOR_LIMITS.maxDeliveriesPerPoll
      )
      .toArray()
  }

  /** received marks a delivery taken; done forgets it. */
  async acks(rev: number, acks: ConnectorAcksRequest['acks']): Promise<boolean> {
    if (!(await this.isCurrent(rev))) {
      return false
    }
    for (const ack of acks) {
      if (ack.step === 'received') {
        this.sql.exec('UPDATE deliveries SET received = 1 WHERE id = ?', ack.deliveryId)
      } else {
        const kind = this.sql.exec<{ trigger_id: string }>('SELECT trigger_id FROM deliveries WHERE id = ?', ack.deliveryId).toArray()[0]?.trigger_id
        this.sql.exec('DELETE FROM deliveries WHERE id = ?', ack.deliveryId)
        // A held message's sender sees whether the host took it (share-messages.ts).
        if (kind === SHARE_SEND) {
          const state = ack.result.outcome === 'accepted' ? 'delivered' : 'not_sent'
          await this.env.DB.prepare(`UPDATE share_held SET state = ? WHERE delivery_id = ? AND state = 'waiting'`).bind(state, ack.deliveryId).run()
        }
      }
    }
    return true
  }

  /** Whether the host polled lately (a held poll, or one since). */
  async online(): Promise<boolean> {
    return Date.now() - Number(this.meta('polledAt') ?? '0') < CONNECTOR_LIMITS.pollTimeoutMs
  }

  /**
   * Queues one delivery (BAD-1893: a person's start or send, a share's), once per eventKey and kind;
   * false when the host's hello does not take its source, or it was queued already.
   */
  async enqueue(eventKey: string, kind: string, delivery: Record<string, unknown> & { conversation: { source: string } }, deliveryId: string = crypto.randomUUID()): Promise<boolean> {
    const hello = this.hello()
    const source = delivery.conversation.source
    if (!hello || (source === 'orca' ? !hello.features.includes('bots.shares') : !hello.sources.includes(source))) {
      return false
    }
    const seq = Number(this.meta('seq') ?? '0') + 1
    const body = { deliveryId, seq, ...delivery }
    const inserted = this.sql.exec(
      `INSERT INTO deliveries (id, seq, body, conversation, expires_at, event_key, trigger_id)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      deliveryId,
      seq,
      JSON.stringify(body),
      JSON.stringify(delivery.conversation),
      Number(delivery.expiresAt ?? Date.now() + CONNECTOR_LIMITS.requestWaitMs),
      eventKey,
      kind
    )
    if (inserted.rowsWritten === 0) {
      return false
    }
    this.setMeta('seq', String(seq))
    this.wakeWaiters()
    return true
  }

  /** Queues a trigger delivery for each of this host's rules the event matches; how many. */
  async route(event: RoutedEvent): Promise<number> {
    const hello = this.hello()
    if (event.conversationOnly || !hello || !hello.features.includes('trigger') || !hello.sources.includes(event.source)) {
      return 0
    }
    const bot = { botUserId: event.botUserId, ownerUserId: event.ownerUserId }
    const fromOwner = event.ownerUserId !== '' && event.quote.actorId === event.ownerUserId
    const onOwnerMessage = event.ownerUserId !== '' && event.match.itemAuthorId === event.ownerUserId
    let queued = 0
    for (const trigger of hello.triggers) {
      if (trigger.source === 'webhook' || !matchesTrigger(trigger, event.match, bot)) {
        continue
      }
      const rule: ConnectorEventTrigger = trigger
      const seq = Number(this.meta('seq') ?? '0') + 1
      const deliveryId = crypto.randomUUID()
      const conversation = { source: event.source, externalId: event.conversationId }
      const waitMs = Math.max(rule.graceMinutes * 60_000, MIN_WAIT_MS)
      const delivery = {
        deliveryId,
        seq,
        expiresAt: Date.now() + Math.min(waitMs, CONNECTOR_LIMITS.requestWaitMs),
        conversation,
        kind: 'trigger',
        automationId: rule.automationId,
        triggerId: rule.id,
        botId: rule.botId,
        ...(rule.inThread ? { inThread: true } : {}),
        event: {
          ...event.quote,
          ...(fromOwner ? { fromOwner: true } : {}),
          ...(onOwnerMessage ? { onOwnerMessage: true } : {})
        }
      }
      const inserted = this.sql.exec(
        `INSERT INTO deliveries (id, seq, body, conversation, expires_at, event_key, trigger_id)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
        deliveryId,
        seq,
        JSON.stringify(delivery),
        JSON.stringify(conversation),
        delivery.expiresAt,
        event.quote.key,
        rule.id
      )
      if (inserted.rowsWritten > 0) {
        this.setMeta('seq', String(seq))
        queued++
      }
    }
    if (queued > 0) {
      this.wakeWaiters()
    }
    return queued
  }

  /** How many deliveries wait, for the operator's view of a host. */
  async pending(): Promise<{ helloRev: number | null; deliveries: number; triggers: number }> {
    const count = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM deliveries').toArray()[0]?.n ?? 0
    const hello = this.hello()
    return { helloRev: hello?.rev ?? null, deliveries: count, triggers: hello?.triggers.length ?? 0 }
  }
}
