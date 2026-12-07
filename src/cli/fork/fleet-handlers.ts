// Fleet view (BAD-1503, FORK.md): the `orca fleet` handlers, bound to this computer's runtime and a
// client per paired server.
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { FLEET_WINDOW_DAYS, FLEET_WINDOW_MAX_DAYS } from '../../shared/fork/fleet-wire'
import { readWorktreePsAcrossServers } from '../workspaces/worktree-ps-fleet'
import { WORKTREE_PS_SINCE_READ_LIMIT } from '../workspaces/worktree-ps-recent'
import { bindCardRouteCalls, FORK_CARD_ROUTE_HANDLERS } from './card-route-handlers'
import { runCardRoute } from './card-route'
import { formatCardRouteOutcome } from './card-route-format'
import { readOwnerToken } from './bot-item-answer'
import { fleetServerClient, readFleetRoster, type FleetClient } from './fleet-hosts'
import { formatFleetOwners, readFleetOwners, type FleetOwnersResult } from './fleet-owners'
import { readFleetNow } from './fleet-now'
import { readFleetWaiting } from './fleet-waiting'
import {
  formatFleetAnswer,
  ownerMessageRef,
  runFleetAnswer,
  type FleetAnswerRequest
} from './fleet-answer'
import { formatFleetNow, formatFleetWaiting } from './fleet-format'

const bare = (id: string): string => id.replace(/^orca_session_id:/, '')

/** Every open agent's state by its bare Orca session id, from `worktree ps` here and on paired servers. */
export async function fleetAgentStates(client: FleetClient): Promise<Map<string, string>> {
  const ps = await readWorktreePsAcrossServers(
    client as Parameters<typeof readWorktreePsAcrossServers>[0],
    { limit: WORKTREE_PS_SINCE_READ_LIMIT }
  ).catch(() => null)
  const states = new Map<string, string>()
  for (const row of ps?.result.worktrees ?? []) {
    for (const agent of row.agents) {
      if (agent.orcaSessionId) {
        states.set(bare(agent.orcaSessionId), agent.state)
      }
    }
  }
  return states
}

function print<T>(ctx: HandlerContext, id: string, result: T, format: (value: T) => string): void {
  const response: RuntimeRpcSuccess<T> = { id, ok: true, result, _meta: { runtimeId: 'cli' } }
  printResult(response, ctx.json, format)
}

function formatOwners(result: FleetOwnersResult): string {
  const card = result.match?.card
  return card
    ? `${formatCardRouteOutcome(card)}\n\n${formatFleetOwners({ ...result, match: undefined })}`
    : formatFleetOwners(result)
}

function answerRequest(
  ctx: HandlerContext,
  base: Pick<FleetAnswerRequest, 'text' | 'relayedBy' | 'ownerQuote' | 'ownerMessage' | 'requestId'>
): Promise<FleetAnswerRequest> | FleetAnswerRequest {
  const item = getOptionalStringFlag(ctx.flags, 'item')
  const message = getOptionalStringFlag(ctx.flags, 'message')
  if (Boolean(item) === Boolean(message)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Name one ask: --item <n> --bot <name>, or --message <id>.'
    )
  }
  if (message) {
    const on = getOptionalStringFlag(ctx.flags, 'on')
    return { ...base, kind: 'message', id: message, ...(on ? { on } : {}) }
  }
  const question = getOptionalStringFlag(ctx.flags, 'question')
  return readOwnerToken(ctx.flags, ctx.cwd).then((ownerToken) => ({
    ...base,
    kind: 'item' as const,
    item: item!,
    bot: getRequiredStringFlag(ctx.flags, 'bot'),
    ownerToken,
    ...(question ? { questionId: question } : {})
  }))
}

export const FORK_FLEET_HANDLERS: Record<string, CommandHandler> = {
  'fleet owners': async (ctx) => {
    const result = await readFleetOwners(
      {
        client: ctx.client,
        serverClient: fleetServerClient(ctx),
        routeCard: (key) =>
          runCardRoute(bindCardRouteCalls(ctx), { key, handOff: false, labelOnly: false })
      },
      getOptionalStringFlag(ctx.flags, 'what')
    )
    print(ctx, 'fleet-owners', result, formatOwners)
  },
  'fleet now': async (ctx) => {
    const [roster, states] = await Promise.all([
      readFleetRoster(ctx.client, fleetServerClient(ctx)),
      fleetAgentStates(ctx.client)
    ])
    const result = await readFleetNow(roster, states, getOptionalStringFlag(ctx.flags, 'bot'))
    print(ctx, 'fleet-now', result, (value) => formatFleetNow(value))
  },
  'fleet waiting': async (ctx) => {
    const days = getOptionalPositiveIntegerFlag(ctx.flags, 'days') ?? FLEET_WINDOW_DAYS
    if (days > FLEET_WINDOW_MAX_DAYS) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--days is at most ${FLEET_WINDOW_MAX_DAYS}.`
      )
    }
    const [roster, states] = await Promise.all([
      readFleetRoster(ctx.client, fleetServerClient(ctx)),
      fleetAgentStates(ctx.client)
    ])
    const live = new Set([...states].filter(([, state]) => state !== 'done').map(([id]) => id))
    const result = await readFleetWaiting(roster, live, {
      days,
      includeEnded: ctx.flags.has('include-ended')
    })
    print(ctx, 'fleet-waiting', result, (value) => formatFleetWaiting(value))
  },
  'fleet answer': async (ctx) => {
    const text = (await readTextOrFileFlag(ctx.flags, ctx.cwd, 'text', true)) ?? ''
    if (!text.trim()) {
      throw new RuntimeClientError('invalid_argument', "Missing --text: the owner's words.")
    }
    const requestId = getOptionalStringFlag(ctx.flags, 'request-id')
    const ownerMessage = ownerMessageRef(ctx.flags)
    const request = await answerRequest(ctx, {
      text,
      relayedBy: getRequiredStringFlag(ctx.flags, 'relayed-by'),
      ownerQuote: ctx.flags.has('owner-quote'),
      ...(ownerMessage ? { ownerMessage } : {}),
      ...(requestId ? { requestId } : {})
    })
    const roster = await readFleetRoster(ctx.client, fleetServerClient(ctx))
    const result = await runFleetAnswer(roster, request)
    print(ctx, 'fleet-answer', result, formatFleetAnswer)
  }
}

export const FORK_CARD_ROUTE_AND_FLEET_HANDLERS: Record<string, CommandHandler> = {
  ...FORK_CARD_ROUTE_HANDLERS,
  ...FORK_FLEET_HANDLERS
}
