// BAD-2210: the wake limit wired to this process: its file, the bots, the orchestration database, the
// mail redrive, the automation service and the Decision inbox. Started with the other guards, on the
// desktop and the headless server alike. Keep electron out of this file.
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { IdleRecoverySettingsSource } from '../../../shared/fork/idle-recovery-settings'
import {
  WAKE_LIMIT_DEFAULT_TARGET,
  type ForkWakeLimitResult
} from '../../../shared/fork/wake-limit'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { noticeAgentGuardFileChanged } from '../agent-guards/agent-guards-host'
import { forkWebhookDeliveryHoldReason } from '../webhooks/webhook-run-hold'
import { startKeptForkWebhookDelivery } from '../webhooks/webhook-service'
import { forkWakeLimits, setForkWakeLimits, WakeLimits, type WakeLimitPorts } from './wake-limit'
import { liveDispatchesOf, tellCoordinatorOfHeldWorker } from './wake-limit-dispatches'
import { installWakeLimitInbox } from './wake-limit-inbox'
import { countForkWakeHeldMail, takeForkWakeMailUnreadWhileLoading } from './wake-limit-mail'
import { dropForkHeldWake, readForkHeldWake, setForkHeldWakeFolder } from './wake-limit-payloads'
import { asKeptDelivery, setForkWakeLimitRuns } from './wake-limit-runs'
import { serializeWakeLimitState, wakeLimitFile, type HeldDelivery } from './wake-limit-state'

const DISPATCH_POLL_MS = 200
const DISPATCH_WAIT_MS = 2 * 60_000

type FireEvent = (automationId: string, event: AutomationRunEvent) => Promise<{ id: string }>
let fireEvent: FireEvent | null = null

/** The automation service's own start of a bot automation's kept webhook call. */
export function setForkWakeLimitFire(fire: FireEvent): void {
  fireEvent = fire
}

/** Whether this chat coordinates a Run with a worker still at work. */
export function coordinatesLiveWorkers(db: OrchestrationDb | null, sessionId: string): boolean {
  if (!db || !isOrcaSessionId(sessionId)) {
    return false
  }
  const live = db.db.prepare(
    "SELECT 1 FROM dispatch_contexts WHERE run_id = ? AND status IN ('pending', 'dispatched') LIMIT 1"
  )
  return db.runs
    .runsBoundToCoordinator({ orcaSessionId: sessionId, paneKey: null, terminalHandle: null })
    .some((run) => live.get(run.id) !== undefined)
}

/** Whether the run started, once its dispatch settled. */
async function started(
  runtime: OrcaRuntimeService,
  automationId: string,
  runId: string
): Promise<boolean> {
  const until = Date.now() + DISPATCH_WAIT_MS
  for (;;) {
    const run = runtime.parts.host
      .requireStore()
      .listAutomationRuns(automationId)
      .find((entry) => entry.id === runId)
    if (!run || (run.status !== 'pending' && run.status !== 'dispatching')) {
      return run !== undefined && !run.status.startsWith('skipped_')
    }
    if (Date.now() > until) {
      // Still launching: it has the delivery, so a second start would repeat it.
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, DISPATCH_POLL_MS))
  }
}

async function startDelivery(
  runtime: OrcaRuntimeService,
  delivery: HeldDelivery
): Promise<'started' | 'later' | 'gone'> {
  const { id, automationId, hookName, event } = delivery
  const automation = runtime.parts.host
    .requireStore()
    .listAutomations()
    .find((entry) => entry.id === automationId)
  const block = hookName === undefined ? null : await readForkHeldWake(id)
  if (!automation || (hookName !== undefined && block === null)) {
    console.warn('[fork wake limit] a held delivery has no automation or payload any more', id)
    await dropForkHeldWake(id)
    return 'gone'
  }
  if (forkWebhookDeliveryHoldReason(automationId, automation.enabled)) {
    return 'later'
  }
  const ran = await asKeptDelivery(automationId, event, async () => {
    const run =
      hookName !== undefined && block !== null
        ? await startKeptForkWebhookDelivery({ automationId, hookName }, block)
        : event && fireEvent
          ? await fireEvent(automationId, event)
          : null
    return run !== null && (await started(runtime, automationId, run.id))
  })
  if (!ran) {
    return 'later'
  }
  await dropForkHeldWake(id)
  return 'started'
}

function chatTitle(sessionId: string): string {
  const name = readAgentSessionRecordStore()?.getRecord(sessionId)?.conversationName
  return name ? name.slice(0, 80) : `Chat ${sessionId.slice(0, 8)}`
}

export function wakeLimitPorts(
  runtime: OrcaRuntimeService,
  save: WakeLimitPorts['save']
): WakeLimitPorts {
  return {
    botOf: (sessionId) =>
      botOfSession(runtime.parts.bots.records, sessionId)?.id ??
      (isBotGroupMemberSession(sessionId) ? sessionId : null),
    coordinatesLiveWorkers: (sessionId) =>
      coordinatesLiveWorkers(runtime.parts.orchestration.getExistingOrchestrationDb(), sessionId),
    worksOnDispatch: (sessionId) =>
      liveDispatchesOf(runtime.parts.orchestration.getExistingOrchestrationDb(), sessionId).length >
      0,
    // After the mail pass that found it at its limit, which only reads.
    tellCoordinator: (worker) =>
      void setImmediate(() =>
        tellCoordinatorOfHeldWorker(
          runtime.parts.orchestration.getExistingOrchestrationDb(),
          worker,
          (mailbox, type) => runtime.parts.mail.notifyMessageArrived(mailbox, type)
        )
      ),
    title: chatTitle,
    redriveMail: (sessionId) => runtime.parts.mail.structuredSessionMail.redrive(sessionId),
    startDelivery: (delivery) => startDelivery(runtime, delivery),
    save,
    now: Date.now
  }
}

let installedFor: OrcaRuntimeService | null = null

/** Reads the file, then holds; mail that came meanwhile waits for it. */
export async function installForkWakeLimit(
  runtime: OrcaRuntimeService,
  stateDirectory: string
): Promise<void> {
  if (installedFor === runtime) {
    return
  }
  installedFor = runtime
  setForkWakeLimits('loading')
  setForkHeldWakeFolder(stateDirectory)
  setForkWakeLimitRuns((automationId) =>
    runtime.parts.host.requireStore().listAutomationRuns(automationId)
  )
  const file = wakeLimitFile(stateDirectory, (notice) =>
    noticeAgentGuardFileChanged(
      notice,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the notify settings are read key by key, each checked.
      runtime.parts.host.requireStore().getSettings() as IdleRecoverySettingsSource
    )
  )
  try {
    const state = await file.load(serializeWakeLimitState)
    setForkWakeLimits(
      new WakeLimits(
        state,
        wakeLimitPorts(runtime, (next) => file.write(serializeWakeLimitState(next)))
      )
    )
  } catch (error) {
    console.warn('[fork wake limit] could not start', error)
    setForkWakeLimits(null)
  }
  installWakeLimitInbox((sessionId) =>
    countForkWakeHeldMail(runtime.parts.orchestration.getExistingOrchestrationDb(), sessionId)
  )
  for (const sessionId of takeForkWakeMailUnreadWhileLoading()) {
    runtime.parts.mail.structuredSessionMail.redrive(sessionId)
  }
}

/** Idempotent. Runtime tests reach the start-up hook too; the limit stays off there. */
export function startForkWakeLimit(runtime: OrcaRuntimeService): void {
  if (!process.env.VITEST) {
    void import('../../orca-profiles/profile-storage-paths')
      .then(({ getProfileUserDataPath }) => installForkWakeLimit(runtime, getProfileUserDataPath()))
      .catch((error: unknown) => console.warn('[fork wake limit] could not start', error))
  }
}

/** The one entry a target names: its id, a unique prefix of 4+ characters, or a bot's name. */
function oneOf<T extends { id: string; name?: string }>(
  entries: readonly T[],
  query: string
): T | null {
  const exact = entries.find((entry) => entry.id === query || entry.name === query)
  if (exact || query.length < 4) {
    return exact ?? null
  }
  const matches = entries.filter((entry) => entry.id.startsWith(query))
  if (matches.length > 1) {
    throw new Error(`"${query.slice(0, 80)}" matches more than one; use more of its id.`)
  }
  return matches[0] ?? null
}

/** `orca guards wake-limit <target> <n|default>`. */
export async function forkSetWakeLimit(
  runtime: OrcaRuntimeService,
  query: string,
  limit: number | null
): Promise<ForkWakeLimitResult> {
  const limits = forkWakeLimits()
  if (!limits) {
    throw new Error('Agent guards are not running on this host yet; try again in a moment.')
  }
  const set = async (target: ForkWakeLimitResult['target'], id: string, name: string) => {
    await limits.setLimit(
      target === 'default' ? WAKE_LIMIT_DEFAULT_TARGET : `${target}:${id}`,
      limit
    )
    return { target, id, name, limit, defaultLimit: limits.defaultLimit() }
  }
  if (query === WAKE_LIMIT_DEFAULT_TARGET) {
    return set('default', query, 'Every other chat')
  }
  const chat = oneOf(
    (readAgentSessionRecordStore()?.listRecords() ?? []).map(({ sessionId }) => ({
      id: sessionId
    })),
    query
  )
  if (chat) {
    return set('chat', chat.id, chatTitle(chat.id))
  }
  const automation = oneOf(
    runtime.parts.host
      .requireStore()
      .listAutomations()
      .map(({ id, name }) => ({ id, name })),
    query
  )
  if (automation) {
    return set('automation', automation.id, automation.name)
  }
  const bot = oneOf(runtime.parts.bots.records.list(), query)
  if (bot) {
    return set('bot', bot.id, bot.name)
  }
  throw new Error(
    `No chat, automation or bot "${query.slice(0, 80)}" on this host. Give an id, a bot's name, or default.`
  )
}
