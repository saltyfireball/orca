// BAD-1126 (FORK.md "Agent event feed"): `orca agent events`, through the host's fork.agent.events
// RPC (on the paired server --environment names); a wait is held by the host, not polled.
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  AGENT_EVENT_FEED_AGENTS,
  AGENT_EVENT_FEED_KINDS,
  AGENT_EVENTS_MAX_LIMIT,
  AGENT_EVENTS_MAX_WAIT_SECONDS,
  FORK_AGENT_EVENTS_METHOD,
  formatAgentEvents,
  type ForkAgentEventsParams,
  type ForkAgentEventsResult
} from '../../shared/fork/agent-event-feed'

/** Room past the host's wait for the answer to come back before the client gives up. */
const WAIT_GRACE_MS = 30_000

function oneOf<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  flag: string
): T | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!allowed.includes(value as T)) {
    throw new RuntimeClientError('invalid_argument', `--${flag} is one of ${allowed.join(', ')}.`)
  }
  return value as T
}

export function agentEventsParams(flags: Map<string, string | boolean>): ForkAgentEventsParams {
  const waitSeconds = getOptionalNonNegativeIntegerFlag(flags, 'wait')
  if (waitSeconds !== undefined && waitSeconds > AGENT_EVENTS_MAX_WAIT_SECONDS) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--wait can be at most ${AGENT_EVENTS_MAX_WAIT_SECONDS} seconds.`
    )
  }
  const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
  if (limit !== undefined && limit > AGENT_EVENTS_MAX_LIMIT) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--limit can be at most ${AGENT_EVENTS_MAX_LIMIT}.`
    )
  }
  const since = getOptionalStringFlag(flags, 'since')
  const kind = oneOf(getOptionalStringFlag(flags, 'kind'), AGENT_EVENT_FEED_KINDS, 'kind')
  const agent = oneOf(getOptionalStringFlag(flags, 'agent'), AGENT_EVENT_FEED_AGENTS, 'agent')
  return {
    ...(since !== undefined ? { since } : {}),
    ...(waitSeconds !== undefined ? { waitSeconds } : {}),
    ...(kind ? { kind } : {}),
    ...(agent ? { agent } : {}),
    ...(limit !== undefined ? { limit } : {})
  }
}

export const FORK_AGENT_EVENTS_HANDLERS: Record<string, CommandHandler> = {
  'agent events': async (ctx) => {
    const params = agentEventsParams(ctx.flags)
    const response = await ctx.client
      .call<ForkAgentEventsResult>(
        FORK_AGENT_EVENTS_METHOD,
        params,
        params.waitSeconds ? { timeoutMs: params.waitSeconds * 1000 + WAIT_GRACE_MS } : undefined
      )
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca host has no agent event feed yet. Update it and try again.'
          )
        }
        throw error
      })
    printResult(response, ctx.json, formatAgentEvents)
  }
}
