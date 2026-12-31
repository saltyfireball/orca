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
import type { ConnectorEvent } from '../../../packages/connector-contract/src/event-messages'
import {
  matchesWebhookCall,
  webhookCallSubject,
  type WebhookCallView
} from '../../../packages/connector-contract/src/webhook-matcher'
import {
  webhookActorId,
  webhookRuleId
} from '../../../packages/connector-contract/src/webhook-names'
import { CONNECTOR_ITEM_ASK_CARD_FEATURE } from '../../../packages/connector-contract/src/item-ask-messages'
import { CONNECTOR_CLOUD_WEBHOOKS_FEATURE } from '../../../packages/connector-contract/src/hello-messages'
import { FORK_GITHUB_EVENT_FEATURES } from '../../../../src/shared/fork/github-event-features'
import type { Env } from './env'
import type { RoutedEvent } from './events'
import { PullConflicts, readsPulls } from './pull-conflicts'

// What this cloud takes beyond the contract version (hello-messages.ts CONNECTOR_CLOUD_FEATURES).
// Only what is served here is listed, so a machine never sends what nothing reads.
export const BLACKFISH_CLOUD_FEATURES = [
  // BAD-1893: bot shares (share-messages.ts).
  'bots.shares',
  'refs',
  'triggers.people',
  // Covers eight kinds, of which three are not in it here: each of those is listed by its own
  // feature once it is sent (FORK_GITHUB_EVENT_FEATURES, BAD-2300).
  'triggers.github2',
  'triggers.workflows',
  'triggers.except',
  'triggers.own',
  // BAD-1896: the shared verbs on the actions route (actions.ts), and the item-ask card (item-asks.ts).
  'actions',
  CONNECTOR_ITEM_ASK_CARD_FEATURE,
  // BAD-1929: a bot's Slack rows (the teams it is on in, with Who can ask per team). A machine sends
  // them only to a cloud that lists this, and without a row no bot serves a Slack mention here.
  'slack.teams'
]

// The kind a held message's delivery is queued under, so its done marks the sender's state.
export const SHARE_SEND = 'share_send'

// A delivery never received is dropped this long after its deadline.
const UNRECEIVED_KEEP_MS = 7 * 24 * 60 * 60 * 1000
const MIN_WAIT_MS = 5 * 60 * 1000

// A turn event a source thread shows (BAD-1896).
export type TurnChange =
  | { kind: 'started' | 'unlinked'; conversation: { source: string; externalId: string } }
  | { kind: 'ended'; conversation: { source: string; externalId: string }; failed: boolean }
  // BAD-1934: a turn's answer, carried on its turn end, since this cloud does not list replies.outbox.
  | {
      kind: 'answer'
      conversation: { source: string; externalId: string }
      turnId: number
      text: string
    }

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
  private readonly pulls: PullConflicts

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
    // BAD-1896. Each linked conversation's turn state, as the host's events tell it.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS turns (
      conversation TEXT PRIMARY KEY,
      pane_key TEXT NOT NULL,
      agent TEXT,
      acts_for TEXT,
      working INTEGER NOT NULL DEFAULT 0,
      turn_id INTEGER,
      prompt TEXT,
      workers_running INTEGER,
      updated_at INTEGER NOT NULL
    )`)
    this.pulls = new PullConflicts(this.sql, env)
  }

  // BAD-2300: the only alarm here is the next read of a followed pull request.
  override async alarm(): Promise<void> {
    await this.pulls.readDue((event, isNew) => this.queueFor(event, isNew))
    await this.planPullRead()
  }

  private async planPullRead(): Promise<void> {
    const at = this.pulls.nextAt()
    if (at !== null) {
      await this.ctx.storage.setAlarm(at)
    }
  }

  private meta(key: string): string | null {
    const rows = this.sql.exec<{ v: string }>('SELECT v FROM meta WHERE k = ?', key).toArray()
    return rows[0]?.v ?? null
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec(
      'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v',
      key,
      value
    )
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
  async sayHello(
    request: ConnectorHelloRequest
  ): Promise<{ helloRev: number; features: string[] }> {
    const rev = Number(this.meta('rev') ?? '0') + 1
    const hello: Hello = {
      rev,
      features: request.features,
      sources: request.sources,
      triggers: request.triggers ?? []
    }
    const features = this.cloudFeatures()
    this.setMeta('rev', String(rev))
    this.setMeta('hello', JSON.stringify(hello))
    this.setMeta('answeredFeatures', JSON.stringify(features))
    // The first poll under it lists what was received and never done.
    this.setMeta('unsettledOwed', '1')
    this.wakeWaiters()
    return { helloRev: rev, features }
  }

  /** What this cloud takes now. Hooks can be made only while the cloud can seal their keys (TOKEN_KEY). */
  private cloudFeatures(): string[] {
    return [
      ...BLACKFISH_CLOUD_FEATURES,
      ...(readsPulls(this.env) ? [FORK_GITHUB_EVENT_FEATURES.pr_conflicted] : []),
      ...(this.env.TOKEN_KEY ? [CONNECTOR_CLOUD_WEBHOOKS_FEATURE] : [])
    ]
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
    // BAD-1929: a deploy that changed what this cloud takes asks the host to say hello again, so it
    // learns the new features (a host sends some things, like its bots' Slack rows, only to a cloud
    // that lists them). Its hello stays current for everything else until the new one.
    if (this.meta('answeredFeatures') !== JSON.stringify(this.cloudFeatures())) {
      return { status: 409, body: { error: 'hello_required' } }
    }
    this.setMeta('polledAt', String(Date.now()))
    this.sql.exec(
      'DELETE FROM deliveries WHERE received = 0 AND expires_at < ?',
      Date.now() - UNRECEIVED_KEEP_MS
    )
    let unsettled: { deliveryId: string; conversation: unknown }[] | undefined
    if (this.meta('unsettledOwed') === '1') {
      this.setMeta('unsettledOwed', '0')
      unsettled = this.sql
        .exec<{ id: string; conversation: string }>(
          'SELECT id, conversation FROM deliveries WHERE received = 1 ORDER BY seq'
        )
        .toArray()
        .map((row) => ({
          deliveryId: row.id,
          conversation: JSON.parse(row.conversation) as unknown
        }))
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
      this.sql.exec(
        'UPDATE deliveries SET sent_at = ?, sent_rev = ? WHERE id = ?',
        now,
        rev,
        row.id
      )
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
      await this.settleWebhookCall(ack)
      if (ack.step === 'received') {
        this.sql.exec('UPDATE deliveries SET received = 1 WHERE id = ?', ack.deliveryId)
      } else {
        const kind = this.sql
          .exec<{ trigger_id: string }>(
            'SELECT trigger_id FROM deliveries WHERE id = ?',
            ack.deliveryId
          )
          .toArray()[0]?.trigger_id
        this.sql.exec('DELETE FROM deliveries WHERE id = ?', ack.deliveryId)
        // A held message's sender sees whether the host took it (share-messages.ts).
        if (kind === SHARE_SEND) {
          const state = ack.result.outcome === 'accepted' ? 'delivered' : 'not_sent'
          await this.env.DB.prepare(
            `UPDATE share_held SET state = ? WHERE delivery_id = ? AND state = 'waiting'`
          )
            .bind(state, ack.deliveryId)
            .run()
        }
      }
    }
    return true
  }

  /**
   * BAD-1896. A cloud-hosted webhook call's history follows its delivery: delivered once its host
   * takes it (received, or done as accepted), refused when the host refuses it. A call already
   * started or settled keeps its state.
   */
  private async settleWebhookCall(ack: ConnectorAcksRequest['acks'][number]): Promise<void> {
    const row = this.sql
      .exec<{ event_key: string | null; conversation: string }>(
        'SELECT event_key, conversation FROM deliveries WHERE id = ?',
        ack.deliveryId
      )
      .toArray()[0]
    if (
      !row?.event_key ||
      (JSON.parse(row.conversation) as { source?: string }).source !== 'webhook'
    ) {
      return
    }
    const refused = ack.step === 'done' && ack.result.outcome === 'refused'
    await this.env.DB.prepare(
      `UPDATE hook_calls SET state = ? WHERE call_id = ? AND state IN (${refused ? `'queued', 'delivered'` : `'queued'`})`
    )
      .bind(refused ? 'refused' : 'delivered', row.event_key)
      .run()
  }

  /**
   * BAD-1896. Applies one batch of turn events under the current hello, once per seq (a retry or a
   * late original above nothing newer changes nothing); null under another hello. The changes a
   * source thread shows (a turn started or ended, a chat unlinked) are answered for the caller.
   */
  async takeEvents(
    rev: number,
    seq: number,
    events: readonly ConnectorEvent[]
  ): Promise<TurnChange[] | null> {
    if (!(await this.isCurrent(rev))) {
      return null
    }
    const mark = `eventsSeq:${rev}`
    const highWater = Number(this.meta(mark) ?? '-1')
    if (seq <= highWater) {
      return []
    }
    this.setMeta(mark, String(seq))
    const now = Date.now()
    const changes: TurnChange[] = []
    const key = (conversation: { source: string; externalId: string }) =>
      `${conversation.source}:${conversation.externalId}`
    const upsert = (conversation: { source: string; externalId: string }, paneKey: string) =>
      this.sql.exec(
        `INSERT INTO turns (conversation, pane_key, updated_at) VALUES (?, ?, ?) ON CONFLICT (conversation) DO UPDATE SET pane_key = excluded.pane_key, updated_at = excluded.updated_at`,
        key(conversation),
        paneKey,
        now
      )
    for (const event of events) {
      switch (event.kind) {
        case 'snapshot':
          // Batch 0 of a hello: what it lists replaces every row.
          this.sql.exec('DELETE FROM turns')
          for (const row of event.conversations) {
            this.sql.exec(
              `INSERT INTO turns (conversation, pane_key, agent, working, turn_id, prompt, workers_running, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              key(row.conversation),
              row.paneKey,
              row.agent,
              row.working ? 1 : 0,
              row.turnId ?? null,
              row.prompt ? JSON.stringify(row.prompt) : null,
              row.workersRunning === undefined ? null : row.workersRunning ? 1 : 0,
              now
            )
          }
          break
        case 'linked':
          upsert(event.conversation, event.paneKey)
          this.sql.exec(
            'UPDATE turns SET agent = ?, acts_for = COALESCE(?, acts_for) WHERE conversation = ?',
            event.agent,
            event.actsFor ?? null,
            key(event.conversation)
          )
          break
        case 'acts-for':
          upsert(event.conversation, event.paneKey)
          this.sql.exec(
            'UPDATE turns SET acts_for = ? WHERE conversation = ?',
            event.actsFor,
            key(event.conversation)
          )
          break
        case 'unlinked':
          this.sql.exec('DELETE FROM turns WHERE conversation = ?', key(event.conversation))
          changes.push({ kind: 'unlinked', conversation: event.conversation })
          break
        case 'prompt':
          upsert(event.conversation, event.paneKey)
          this.sql.exec(
            'UPDATE turns SET prompt = ? WHERE conversation = ?',
            event.answered ? null : JSON.stringify(event.prompt),
            key(event.conversation)
          )
          break
        case 'turn-started': {
          upsert(event.conversation, event.paneKey)
          const started = this.sql.exec(
            'UPDATE turns SET working = 1, turn_id = ? WHERE conversation = ? AND (turn_id IS NULL OR turn_id <= ?)',
            event.at,
            key(event.conversation),
            event.at
          )
          if (started.rowsWritten > 0) {
            changes.push({ kind: 'started', conversation: event.conversation })
          }
          break
        }
        case 'turn-ended': {
          upsert(event.conversation, event.paneKey)
          // A turn end older than the newest turn changes nothing.
          const ended = this.sql.exec(
            'UPDATE turns SET working = 0, prompt = NULL WHERE conversation = ? AND (turn_id IS NULL OR turn_id <= ?)',
            key(event.conversation),
            event.turnId
          )
          // BAD-1934: without replies.outbox the machine sends a delivery's answer here, so it is
          // posted even when a newer turn already started. A turn typed in Orca is not mirrored, and
          // a stateOnly end's answer goes through the reply outbox instead.
          if (event.origin !== 'local' && !event.stateOnly && event.lastAssistantMessage?.trim()) {
            changes.push({
              kind: 'answer',
              conversation: event.conversation,
              turnId: event.turnId,
              text: event.lastAssistantMessage
            })
          }
          if (ended.rowsWritten > 0 && event.origin !== 'local') {
            changes.push({
              kind: 'ended',
              conversation: event.conversation,
              failed: event.failure !== undefined
            })
          }
          break
        }
        case 'workers':
          upsert(event.conversation, event.paneKey)
          this.sql.exec(
            'UPDATE turns SET workers_running = ? WHERE conversation = ?',
            event.running ? 1 : 0,
            key(event.conversation)
          )
          break
        default:
          // reply and activity: this cloud lists neither replies.outbox nor turn.activity.
          break
      }
    }
    return changes
  }

  /** Every linked conversation's turn state, for the operator's view of a host. */
  async turns(): Promise<
    {
      conversation: string
      working: boolean
      turnId: number | null
      prompt: unknown
      actsFor: string | null
      agent: string | null
    }[]
  > {
    return this.sql
      .exec<{
        conversation: string
        working: number
        turn_id: number | null
        prompt: string | null
        acts_for: string | null
        agent: string | null
      }>('SELECT * FROM turns ORDER BY updated_at DESC')
      .toArray()
      .map((row) => ({
        conversation: row.conversation,
        working: row.working === 1,
        turnId: row.turn_id,
        prompt: row.prompt ? (JSON.parse(row.prompt) as unknown) : null,
        actsFor: row.acts_for,
        agent: row.agent
      }))
  }

  /** Whether the host polled lately (a held poll, or one since). */
  async online(): Promise<boolean> {
    return Date.now() - Number(this.meta('polledAt') ?? '0') < CONNECTOR_LIMITS.pollTimeoutMs
  }

  /**
   * Queues one delivery (BAD-1893: a person's start or send, a share's), once per eventKey and kind;
   * false when the host's hello does not take its source, or it was queued already.
   */
  async enqueue(
    eventKey: string,
    kind: string,
    delivery: Record<string, unknown> & { conversation: { source: string } },
    deliveryId: string = crypto.randomUUID()
  ): Promise<boolean> {
    const hello = this.hello()
    const source = delivery.conversation.source
    if (
      !hello ||
      (source === 'orca'
        ? !hello.features.includes('bots.shares')
        : !hello.sources.includes(source))
    ) {
      return false
    }
    // An item's answer goes only to a machine that takes the item-ask card (BAD-1896).
    if (kind === 'item_answer' && !hello.features.includes(CONNECTOR_ITEM_ASK_CARD_FEATURE)) {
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

  /**
   * BAD-1896. A hook's call, queued for its rule when the host's current hello lists the rule (and
   * takes webhook deliveries) and the rule's filters match the call; else ignored.
   */
  async routeWebhook(call: {
    hookId: string
    callId: string
    epoch: number
    sample: boolean
    view: WebhookCallView
    receivedAt: number
  }): Promise<'queued' | 'ignored'> {
    const hello = this.hello()
    const ruleId = webhookRuleId(call.hookId)
    const rule = hello?.features.includes('webhook')
      ? hello.triggers.find((entry) => entry.id === ruleId && entry.source === 'webhook')
      : undefined
    if (!rule || rule.source !== 'webhook' || !matchesWebhookCall(rule, call.view)) {
      return 'ignored'
    }
    const subject = webhookCallSubject(rule, call.view)
    const deliveryId = `trigger:${call.callId}`
    const seq = Number(this.meta('seq') ?? '0') + 1
    const conversation = { source: 'webhook', externalId: deliveryId }
    const expiresAt =
      Date.now() +
      Math.min(Math.max(rule.graceMinutes * 60_000, MIN_WAIT_MS), CONNECTOR_LIMITS.requestWaitMs)
    const delivery = {
      deliveryId,
      seq,
      expiresAt,
      conversation,
      kind: 'trigger',
      automationId: rule.automationId,
      triggerId: rule.id,
      botId: rule.botId,
      event: {
        key: call.callId,
        actorId: webhookActorId(call.hookId),
        ...(subject ? { subject } : {}),
        occurredAt: call.receivedAt,
        webhook: {
          callId: call.callId,
          epoch: call.epoch,
          hostGen: 1,
          ...(call.sample ? { sample: true } : {})
        }
      }
    }
    const inserted = this.sql.exec(
      `INSERT INTO deliveries (id, seq, body, conversation, expires_at, event_key, trigger_id) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      deliveryId,
      seq,
      JSON.stringify(delivery),
      JSON.stringify(conversation),
      expiresAt,
      call.callId,
      rule.id
    )
    if (inserted.rowsWritten === 0) {
      return 'ignored'
    }
    this.setMeta('seq', String(seq))
    this.wakeWaiters()
    return 'queued'
  }

  /** Drops queued deliveries of these events that the host has not received yet; how many went. */
  async cancelEvents(eventKeys: readonly string[]): Promise<number> {
    let dropped = 0
    for (const key of eventKeys) {
      dropped += this.sql.exec(
        'DELETE FROM deliveries WHERE event_key = ? AND received = 0',
        key
      ).rowsWritten
    }
    return dropped
  }

  /** Queues a trigger delivery for each of this host's rules the event matches; how many. */
  async route(event: RoutedEvent): Promise<number> {
    const hello = this.hello()
    if (
      event.conversationOnly ||
      !hello ||
      !hello.features.includes('trigger') ||
      !hello.sources.includes(event.source)
    ) {
      return 0
    }
    if (event.mergeCheck) {
      this.pulls.note(event, hello.triggers)
      await this.planPullRead()
    }
    return this.queueFor(event).length
  }

  /** Queues the event for each rule it matches (and `isNew` takes); the rules that got it. */
  private queueFor(
    event: RoutedEvent,
    isNew: (trigger: ConnectorEventTrigger) => boolean = () => true
  ): ConnectorEventTrigger[] {
    const bot = { botUserId: event.botUserId, ownerUserId: event.ownerUserId }
    const fromOwner = event.ownerUserId !== '' && event.quote.actorId === event.ownerUserId
    const onOwnerMessage =
      event.ownerUserId !== '' && event.match.itemAuthorId === event.ownerUserId
    const queued: ConnectorEventTrigger[] = []
    for (const trigger of this.hello()?.triggers ?? []) {
      if (
        trigger.source === 'webhook' ||
        !matchesTrigger(trigger, event.match, bot) ||
        !isNew(trigger)
      ) {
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
        // BAD-2330: automations whose rules read the same share a rule id.
        `${rule.automationId} ${rule.id}`
      )
      if (inserted.rowsWritten > 0) {
        this.setMeta('seq', String(seq))
        queued.push(rule)
      }
    }
    if (queued.length > 0) {
      this.wakeWaiters()
    }
    return queued
  }

  /** How many deliveries wait, for the operator's view of a host. */
  async pending(): Promise<{ helloRev: number | null; deliveries: number; triggers: number }> {
    const count =
      this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM deliveries').toArray()[0]?.n ?? 0
    const hello = this.hello()
    return {
      helloRev: hello?.rev ?? null,
      deliveries: count,
      triggers: hello?.triggers.length ?? 0
    }
  }
}
