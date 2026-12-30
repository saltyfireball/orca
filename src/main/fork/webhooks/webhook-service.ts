// SLRM-2271 (FORK.md "Webhook automations"): keeps the listener in step with settings, starts the
// run a delivery asks for, and answers `orca webhooks` and the Settings card.
import { isIP } from 'node:net'
import type { Server } from 'node:http'
import {
  resolveForkWebhookSettings,
  type ForkWebhookAddParams,
  type ForkWebhookListResult,
  type ForkWebhookRemoveResult,
  type ForkWebhookSecretResult,
  type ForkWebhookSettings,
  type ResolvedForkWebhookSettings
} from '../../../shared/fork/webhooks'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { Automation } from '#shared/automations/automation-definition'
import { keepForkWebhookWake } from '../wake-limit/wake-limit-payloads'
import { forkWakeDeliveryChat } from '../wake-limit/wake-limit-runs'
import type { AutomationOwnerPrecondition } from '../../../shared/automations/ownership/automation-owner-precondition'
import { WebhookStore, type StoredWebhook } from './webhook-store'
import { startWebhookListener, type WebhookRunStart } from './webhook-listener'
import {
  dropWebhookPayload,
  formatWebhookPayloadBlock,
  queueWebhookPayload
} from './webhook-payload'
import { openForkWebhookPayloads } from './webhook-run-payload'
import { forkWebhookDeliveryHoldReason, runAsForkWebhookDelivery } from './webhook-run-hold'

const SETTINGS_POLL_MS = 5_000
const WAITING_FOR_A_PERSON =
  'its chat is at the wake limit; the delivery is kept until a person writes there'

type ListedAutomation = Pick<Automation, 'id' | 'name'> &
  Partial<Pick<Automation, 'enabled' | 'bot'>> & { reuseSession?: boolean }

export type WebhookRuntime = {
  parts: {
    commands: {
      automations: {
        runNow(id: string, expectedOwner?: AutomationOwnerPrecondition): Promise<{ id: string }>
        ownerPrecondition(id: string): AutomationOwnerPrecondition | null
      }
    }
    host: {
      requireStore(): {
        getSettings(): unknown
        listAutomations?(): readonly ListedAutomation[]
        listAutomationRuns?(): readonly Pick<AutomationRun, 'forkWebhookPayloadId'>[]
        getProfileStorageDirectory?(): string
      }
    }
  }
}

type WebhookHost = {
  store: WebhookStore
  runtime: WebhookRuntime
  server: Server | null
  listeningKey: string | null
  error: string | null
  lastDelivery: Map<string, { at: number; result: string }>
  timer: ReturnType<typeof setInterval> | null
  applying: Promise<void>
}

let active: WebhookHost | null = null

function readSettings(runtime: WebhookRuntime): ResolvedForkWebhookSettings | null {
  try {
    const settings = runtime.parts.host.requireStore().getSettings() as {
      forkWebhooks?: ForkWebhookSettings
    }
    return resolveForkWebhookSettings(settings.forkWebhooks)
  } catch {
    return null
  }
}

function urlHost(bindHost: string): string {
  const shown = bindHost === '0.0.0.0' || bindHost === '::' ? '<this-host-address>' : bindHost
  return isIP(shown) === 6 ? `[${shown}]` : shown
}

function hookUrl(settings: ResolvedForkWebhookSettings, id: string): string {
  return `http://${urlHost(settings.bindHost)}:${settings.port}/hooks/${id}`
}

async function stopListener(host: WebhookHost): Promise<void> {
  const server = host.server
  host.server = null
  host.listeningKey = null
  if (server) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

async function startRun(
  host: WebhookHost,
  hook: StoredWebhook,
  event: string | undefined,
  body: string
): Promise<WebhookRunStart> {
  const settings = readSettings(host.runtime) ?? resolveForkWebhookSettings(undefined)
  const block = formatWebhookPayloadBlock({
    hookName: hook.name,
    event,
    body,
    maxChars: settings.payloadMaxChars
  })
  // BAD-1627: a delivery held now queues no payload; its run is still asked for, so run history
  // records it as skipped with the hook's name, and the sender is told why.
  // BAD-1685: a switched-off automation holds its hooks' deliveries.
  const automation = automationEntry(host, hook.automationId)
  const held = forkWebhookDeliveryHoldReason(hook.automationId, automation?.enabled !== false)
  // BAD-2210: its chat is at the wake limit: the delivery is kept, on disk before the sender hears.
  const waiting = held ? null : forkWakeDeliveryChat(automation)
  const kept = { automationId: hook.automationId, hookName: hook.name }
  if (waiting) {
    await keepForkWebhookWake(waiting, kept, block)
  } else if (!held) {
    queueWebhookPayload(hook.automationId, block, Date.now())
  }
  const drop = (heldFor?: string): void => {
    dropWebhookPayload(hook.automationId, block)
    if (heldFor && !waiting) {
      void keepForkWebhookWake(heldFor, kept, block).catch((error: unknown) =>
        console.error('[webhooks] could not keep a held delivery:', error)
      )
    }
  }
  try {
    const owner =
      host.runtime.parts.commands.automations.ownerPrecondition(hook.automationId) ?? undefined
    // BAD-1592: a delivery is no person's Run now; Pause all and the caps skip it.
    // BAD-1627: a run the dispatch refuses later (the state changed since) drops the payload too.
    const run = await runAsForkWebhookDelivery(
      { hookName: hook.name, automationId: hook.automationId, onRefused: drop },
      () => host.runtime.parts.commands.automations.runNow(hook.automationId, owner)
    )
    const skipped = held ?? (waiting ? WAITING_FOR_A_PERSON : null)
    return skipped ? { runId: run.id, skipped } : { runId: run.id }
  } catch (error) {
    drop()
    throw error
  }
}

/** BAD-2210: the run of a delivery the wake limit kept, as the delivery it was. */
export async function startKeptForkWebhookDelivery(
  delivery: { automationId: string; hookName: string },
  block: string
): Promise<{ id: string }> {
  const { runtime } = requireHost()
  const { automationId, hookName } = delivery
  queueWebhookPayload(automationId, block, Date.now())
  const onRefused = (): void => dropWebhookPayload(automationId, block)
  try {
    const owner = runtime.parts.commands.automations.ownerPrecondition(automationId) ?? undefined
    return await runAsForkWebhookDelivery({ hookName, automationId, onRefused }, () =>
      runtime.parts.commands.automations.runNow(automationId, owner)
    )
  } catch (error) {
    onRefused()
    throw error
  }
}

async function apply(host: WebhookHost): Promise<void> {
  const settings = readSettings(host.runtime)
  const wanted = settings?.enabled ? `${settings.bindHost}:${settings.port}` : null
  if (wanted === host.listeningKey && (wanted === null || host.server)) {
    return
  }
  await stopListener(host)
  if (!settings || !wanted) {
    host.error = null
    return
  }
  if (isIP(settings.bindHost) === 0) {
    host.error = `The bind address "${settings.bindHost}" is not an IP address.`
    host.listeningKey = wanted
    return
  }
  try {
    host.server = await startWebhookListener(settings, {
      settings: () => readSettings(host.runtime) ?? settings,
      hook: (id) => host.store.get(id),
      startRun: (hook, event, body) => startRun(host, hook, event, body),
      recordDelivery: (hookId, result) => host.lastDelivery.set(hookId, { at: Date.now(), result })
    })
    host.error = null
  } catch (error) {
    host.error = `Could not listen on ${wanted}: ${error instanceof Error ? error.message : String(error)}`
    console.error('[webhooks]', host.error)
  }
  host.listeningKey = wanted
}

function schedule(host: WebhookHost): Promise<void> {
  host.applying = host.applying
    .then(() => apply(host))
    .catch((error: unknown) => {
      console.error('[webhooks] Could not apply settings:', error)
    })
  return host.applying
}

/** BAD-2166: beside the profile's own data, so another profile's payloads are left alone. */
function openPayloads(host: WebhookHost, userDataPath: string): void {
  let store: ReturnType<WebhookRuntime['parts']['host']['requireStore']> | null = null
  try {
    store = host.runtime.parts.host.requireStore()
  } catch {
    // No store: nothing is known to be unused.
  }
  void openForkWebhookPayloads(store?.getProfileStorageDirectory?.() ?? userDataPath, () =>
    store?.listAutomationRuns?.()
  )
}

/** One hook in the RPC server's constructor; the newest server's runtime owns the listener. */
export function attachForkWebhooks(options: {
  userDataPath: string
  runtime: WebhookRuntime
}): void {
  if (active?.timer) {
    clearInterval(active.timer)
  }
  if (active) {
    void stopListener(active)
  }
  const host: WebhookHost = {
    store: new WebhookStore(options.userDataPath),
    runtime: options.runtime,
    server: null,
    listeningKey: null,
    error: null,
    lastDelivery: new Map(),
    timer: null,
    applying: Promise.resolve()
  }
  host.timer = setInterval(() => void schedule(host), SETTINGS_POLL_MS)
  host.timer.unref?.()
  active = host
  openPayloads(host, options.userDataPath)
  void schedule(host)
}

function requireHost(): WebhookHost {
  if (!active) {
    throw new Error('Webhooks are not available on this host.')
  }
  return active
}

function automationEntry(host: WebhookHost, automationId: string): ListedAutomation | null {
  try {
    return (
      host.runtime.parts.host
        .requireStore()
        .listAutomations?.()
        ?.find((entry) => entry.id === automationId) ?? null
    )
  } catch {
    return null
  }
}

function automationName(host: WebhookHost, automationId: string): string | null {
  return automationEntry(host, automationId)?.name ?? null
}

export async function listForkWebhooks(): Promise<ForkWebhookListResult> {
  const host = requireHost()
  await schedule(host)
  const settings = readSettings(host.runtime) ?? resolveForkWebhookSettings(undefined)
  return {
    enabled: settings.enabled,
    listening: host.server ? `${settings.bindHost}:${settings.port}` : null,
    error: host.error,
    hooks: host.store.list().map((hook) => ({
      id: hook.id,
      name: hook.name,
      automationId: hook.automationId,
      automationName: automationName(host, hook.automationId),
      events: hook.events,
      when: hook.when,
      url: hookUrl(settings, hook.id),
      createdAt: hook.createdAt,
      lastDelivery: host.lastDelivery.get(hook.id) ?? null
    }))
  }
}

function secretResult(host: WebhookHost, hook: StoredWebhook): ForkWebhookSecretResult {
  const settings = readSettings(host.runtime) ?? resolveForkWebhookSettings(undefined)
  return { id: hook.id, name: hook.name, url: hookUrl(settings, hook.id), secret: hook.secret }
}

export async function addForkWebhook(
  params: ForkWebhookAddParams
): Promise<ForkWebhookSecretResult> {
  const host = requireHost()
  if (automationName(host, params.automationId) === null) {
    throw new Error(
      `No automation has the id "${params.automationId}". Run "orca automations list".`
    )
  }
  const hook = await host.store.add({
    name: params.name,
    automationId: params.automationId,
    events: params.events ?? [],
    when: params.when ?? []
  })
  return secretResult(host, hook)
}

/** BAD-1592: the automation a hook (id or name) starts, for the maker rule; null when none matches. */
export function forkWebhookAutomationId(target: string): string | null {
  try {
    return requireHost().store.find(target).automationId
  } catch {
    return null
  }
}

export async function rotateForkWebhook(target: string): Promise<ForkWebhookSecretResult> {
  const host = requireHost()
  return secretResult(host, await host.store.rotate(target))
}

export async function removeForkWebhook(target: string): Promise<ForkWebhookRemoveResult> {
  const host = requireHost()
  const hook = await host.store.remove(target)
  host.lastDelivery.delete(hook.id)
  return { id: hook.id, name: hook.name }
}
