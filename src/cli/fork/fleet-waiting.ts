// Fleet view (BAD-1503, FORK.md): `orca fleet waiting`, every open ask on the owner across this
// computer and its paired servers: each bot's Needs you items with their asks and options; worker
// questions and escalations no reply answered whose Run no live agent coordinates (a person's own
// Run, or one whose coordinator chat is gone); and bot to bot questions sent for the owner that no
// reply answered (`fork.fleet.ownerRequests`, hosts with BAD-1503).
import type { BotItem } from '../../shared/bots/bot-items'
import type { OrchestrationMessageSummary } from '../../shared/orchestration/mailbox/orchestration-check-output'
import type { ForkWorkerCoordinator } from '../../shared/fork/agent-worker-line'
import {
  FLEET_WINDOW_DAYS,
  FORK_FLEET_OWNER_REQUESTS_METHOD,
  type FleetOwnerRequest,
  type ForkFleetOwnerRequestsResult
} from '../../shared/fork/fleet-wire'
import { ownerHardGates, type OwnerHardGate } from '../../shared/fork/owner-relay'
import { oneLine } from '../workspaces/worktree-ps-format'
import { RuntimeClientError } from '../runtime/connection/types'
import { fleetItem } from './fleet-now'
import { FLEET_CALL_TIMEOUT_MS, fleetRead, type FleetHost, type FleetRoster } from './fleet-hosts'

const INBOX_LIMIT = 500
const DAY_MS = 86_400_000

export type FleetWaitingItem = {
  kind: 'item'
  bot: string
  machine: string
  /** What `--on` takes for a paired server's; null here. */
  on: string | null
  number: number
  title: string
  ask: string | null
  /** Each question line with its quick replies, the recommended one marked. */
  questions: { question: string; options: string[]; recommended: string | null }[]
  /** `--question` for an answer to exactly this ask. */
  questionId: string | null
  hardGates: OwnerHardGate[]
  link: string
}

export type FleetWaitingQuestion = {
  kind: 'question'
  machine: string
  /** What `--on` takes for a paired server's; null here. */
  on: string | null
  /** The message id: what `orca fleet answer --message` and `orchestration reply --id` take. */
  id: string
  type: string
  from: string
  to: string
  subject: string | null
  text: string | null
  at: number
  /** Why it waits on the owner. */
  why: 'person-run' | 'coordinator-gone'
  hardGates: OwnerHardGate[]
  link: string
}

export type FleetWaitingRequest = FleetOwnerRequest & {
  kind: 'request'
  machine: string
  /** What `--on` takes for a paired server's; null here. */
  on: string | null
  hardGates: OwnerHardGate[]
}

export type FleetWaitingResult = {
  items: FleetWaitingItem[]
  questions: FleetWaitingQuestion[]
  requests: FleetWaitingRequest[]
  /** A host or bot whose read failed, and why. */
  errors: string[]
  unreachable: string[]
}

/** Live agent chats across the hosts read, by bare Orca session id. */
export type FleetLiveChats = ReadonlySet<string>

function waitingItem(item: BotItem, botId: string, bot: string, host: FleetHost): FleetWaitingItem {
  const decisions = item.question?.decisions ?? []
  return {
    kind: 'item',
    bot,
    machine: host.machine,
    on: host.server?.on ?? null,
    number: item.number,
    title: item.title,
    ask: oneLine(item.question?.text ?? null),
    questions: decisions.map((decision) => ({
      question: decision.question,
      options: decision.replies.map((reply) => reply.label),
      recommended: decision.replies.find((reply) => reply.recommended)?.label ?? null
    })),
    questionId: item.question?.eventId ?? null,
    hardGates: ownerHardGates([
      item.title,
      item.description,
      item.question?.text,
      ...decisions.flatMap((d) => [d.question, ...d.replies.flatMap((r) => [r.label, r.detail])])
    ]),
    link: fleetItem(item, botId).link
  }
}

const isAsk = (message: OrchestrationMessageSummary): boolean =>
  message.type === 'question' || message.type === 'escalation'

const createdAt = (message: OrchestrationMessageSummary & { created_at?: string }): number =>
  message.created_at ? Date.parse(message.created_at) : 0

/** Asks to a Run that nothing in its thread answered since, newest first. */
export function unansweredRunAsks(
  messages: readonly (OrchestrationMessageSummary & {
    thread_id?: string | null
    created_at?: string
  })[],
  since: number
): typeof messages {
  return messages.filter(
    (message) =>
      isAsk(message) &&
      message.to_handle?.startsWith('run:') === true &&
      createdAt(message) >= since &&
      !messages.some(
        (reply) =>
          reply.id !== message.id &&
          reply.thread_id === message.id &&
          reply.from_handle === message.to_handle
      )
  )
}

const bareSession = (id: string): string => id.replace(/^orca_session_id:/, '')

/** Why a Run's ask waits on the owner; null when a bot, a live agent chat or another computer coordinates it. */
export function ownerWaitReason(
  coordinator: ForkWorkerCoordinator | undefined,
  live: FleetLiveChats
): FleetWaitingQuestion['why'] | null {
  // A bot's Run is the bot's to answer; one coordinated from another computer is listed there.
  if (coordinator?.bot || coordinator?.coordinatedFrom) {
    return null
  }
  if (!coordinator?.chat) {
    return 'person-run'
  }
  return live.has(bareSession(coordinator.chat)) ? null : 'coordinator-gone'
}

async function hostQuestions(
  host: FleetHost,
  live: FleetLiveChats,
  since: number
): Promise<FleetWaitingQuestion[]> {
  const { messages } = (
    await host.client.call<{ messages: OrchestrationMessageSummary[] }>(
      'orchestration.inbox',
      { limit: INBOX_LIMIT },
      { timeoutMs: FLEET_CALL_TIMEOUT_MS }
    )
  ).result
  const asks = unansweredRunAsks(messages, since)
  const runs = new Map<string, Promise<FleetWaitingQuestion['why'] | null>>()
  const reason = (runId: string) => {
    const known = runs.get(runId)
    if (known) {
      return known
    }
    const read = host.client
      .call<{ forkCoordinator?: ForkWorkerCoordinator }>(
        'orchestration.runShow',
        { id: runId },
        { timeoutMs: FLEET_CALL_TIMEOUT_MS }
      )
      .then((response) => ownerWaitReason(response.result.forkCoordinator, live))
      .catch(() => null)
    runs.set(runId, read)
    return read
  }
  const rows = await Promise.all(
    asks.map(async (message): Promise<FleetWaitingQuestion[]> => {
      const why = await reason(message.to_handle!.slice('run:'.length))
      return why
        ? [
            {
              kind: 'question',
              machine: host.machine,
              on: host.server?.on ?? null,
              id: message.id,
              type: message.type ?? 'question',
              from: message.from_handle,
              to: message.to_handle!,
              subject: oneLine(message.subject ?? null),
              text: oneLine(message.body ?? null),
              at: createdAt(message),
              why,
              hardGates: ownerHardGates([message.subject, message.body]),
              link: message.from_handle
            }
          ]
        : []
    })
  )
  return rows.flat()
}

async function hostRequests(host: FleetHost, days: number): Promise<FleetWaitingRequest[]> {
  const { requests } = (
    await host.client
      .call<ForkFleetOwnerRequestsResult>(
        FORK_FLEET_OWNER_REQUESTS_METHOD,
        { days },
        { timeoutMs: FLEET_CALL_TIMEOUT_MS }
      )
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new Error('this host needs a Blackfish build with BAD-1503 to list them')
        }
        throw error
      })
  ).result
  return requests.map((request) => ({
    ...request,
    kind: 'request',
    machine: host.machine,
    on: host.server?.on ?? null,
    hardGates: ownerHardGates([request.subject, request.text])
  }))
}

export async function readFleetWaiting(
  roster: FleetRoster,
  live: FleetLiveChats,
  now: number,
  days = FLEET_WINDOW_DAYS
): Promise<FleetWaitingResult> {
  const since = now - days * DAY_MS
  const items = await Promise.all(
    roster.bots.map(async (bot) => {
      const host = roster.hostOf(bot)
      const read = await fleetRead(
        async () =>
          (
            await host.client.call<{ items: BotItem[] }>(
              'bots.items.list',
              { botId: bot.id, statuses: ['needs_you'], everyone: true, limit: 100 },
              { timeoutMs: FLEET_CALL_TIMEOUT_MS }
            )
          ).result.items
      )
      return {
        rows: (read.value ?? []).map((item) => waitingItem(item, bot.id, bot.name, host)),
        error: read.error ? `${bot.name} items (${host.machine}): ${read.error}` : null
      }
    })
  )
  const perHost = await Promise.all(
    roster.hosts.map(async (host) => {
      const [questions, requests] = await Promise.all([
        fleetRead(() => hostQuestions(host, live, since)),
        fleetRead(() => hostRequests(host, days))
      ])
      return {
        questions: questions.value ?? [],
        requests: requests.value ?? [],
        errors: [
          ...(questions.error ? [`${host.machine} questions: ${questions.error}`] : []),
          ...(requests.error ? [`${host.machine} bot requests: ${requests.error}`] : [])
        ]
      }
    })
  )
  return {
    items: items.flatMap((bot) => bot.rows),
    questions: perHost.flatMap((host) => host.questions).toSorted((a, b) => b.at - a.at),
    requests: perHost.flatMap((host) => host.requests).toSorted((a, b) => b.at - a.at),
    errors: [
      ...items.flatMap((bot) => (bot.error ? [bot.error] : [])),
      ...perHost.flatMap((host) => host.errors)
    ],
    unreachable: roster.unreachable
  }
}
