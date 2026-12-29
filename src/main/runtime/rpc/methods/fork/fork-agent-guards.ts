// Agent guards (FORK.md, SLRM-2385): `orca guards`. List the agents a guard warned or paused and
// the agents with a spend cap on this host, lift a pause, or set a chat, a Run or an automation
// its own cap (BAD-679). No call
// carries text to send to an agent.
import { defineMethod } from '../../core'
import { FORK_COMMAND_GUARDS_METHODS } from './fork-command-guards'
import {
  ForkGuardsAutomationCapParams,
  ForkGuardsCapParams,
  ForkGuardsListParams,
  ForkGuardsTargetParams,
  ForkGuardsWakeLimitParams,
  type ForkGuardsAutomationCapResult,
  type ForkGuardsCapResult,
  type ForkGuardsListResult,
  type ForkGuardsResumeResult
} from '../../../../../shared/fork/agent-guards-wire'
import {
  forkAgentGuardList,
  forkAgentGuardResume,
  forkAgentGuardSetAutomationCap,
  forkAgentGuardSetCap
} from '../../../../fork/agent-guards/agent-guards-service'
import type { ForkWakeLimitResult } from '../../../../../shared/fork/wake-limit'
import { forkWakeLimits } from '../../../../fork/wake-limit/wake-limit'
import { forkSetWakeLimit } from '../../../../fork/wake-limit/wake-limit-live'
import { forkRequireOwnerPerson } from '../../../../fork/pairing-person/pairing-person-rpc'

/** `$5.00`, or `default` for null (follow the setting again), for the person's question. */
const usdText = (usd: number | null | undefined): string | null =>
  usd === undefined ? null : usd === null ? 'default' : `$${usd.toFixed(2)}`

// BAD-686: the command guards' methods ride along, so rpc-method-registry.ts is untouched.
export const FORK_AGENT_GUARDS_METHODS = [
  ...FORK_COMMAND_GUARDS_METHODS,
  defineMethod({
    name: 'fork.guards.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkGuardsListParams,
    handler: async (): Promise<ForkGuardsListResult> => ({
      ...forkAgentGuardList(),
      ...(forkWakeLimits() ? { wakes: forkWakeLimits()!.list() } : {})
    })
  }),
  defineMethod({
    name: 'fork.guards.resume',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkGuardsTargetParams,
    // BAD-1443: lifting a pause, or setting a cap below, is the owner's: an agent's call waits for a
    // person, as the settings keys behind the same guards do (BAD-1393). list stays open.
    handler: async (params, ctx): Promise<ForkGuardsResumeResult> => {
      await forkRequireOwnerPerson(ctx, 'guard-resume', params, `Agent ${params.id}.`)
      return forkAgentGuardResume(params.id)
    }
  }),
  defineMethod({
    name: 'fork.guards.cap',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkGuardsCapParams,
    handler: async (params, ctx): Promise<ForkGuardsCapResult> => {
      await forkRequireOwnerPerson(
        ctx,
        'guard-cap',
        params,
        `${params.run === true ? 'Run of' : 'Chat'} ${params.id}: ${params.usd > 0 ? `$${params.usd.toFixed(2)}` : 'back to the default'}.`
      )
      return forkAgentGuardSetCap(params.id, params.usd, params.run === true)
    }
  }),
  defineMethod({
    name: 'fork.guards.automationCap',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkGuardsAutomationCapParams,
    handler: async (params, ctx): Promise<ForkGuardsAutomationCapResult> => {
      const caps = (
        [
          ['per run', params.run],
          ['per day', params.day],
          ['per 7 days', params.week]
        ] as const
      ).flatMap(([what, usd]) => (usdText(usd) === null ? [] : [`${what} ${usdText(usd)}`]))
      if (params.minutes !== undefined) {
        caps.push(params.minutes ? `time limit ${params.minutes} min a run` : 'no time limit a run')
      }
      if (params.messages !== undefined) {
        caps.push(
          params.messages === 0
            ? 'no limit of runs by group messages'
            : `runs by group messages ${params.messages ?? 'default'} an hour`
        )
      }
      await forkRequireOwnerPerson(
        ctx,
        'automation-cap',
        params,
        `Automation ${params.id}: ${caps.join(', ')}.`
      )
      return forkAgentGuardSetAutomationCap(params.id, {
        runUsd: params.run,
        dayUsd: params.day,
        weekUsd: params.week,
        runMinutes: params.minutes,
        messagesPerHour: params.messages
      })
    }
  }),
  defineMethod({
    name: 'fork.guards.wakeLimit',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkGuardsWakeLimitParams,
    // BAD-2210: an agent never raises the limit that holds it.
    handler: async (params, ctx): Promise<ForkWakeLimitResult> => {
      const limit =
        params.limit === null
          ? 'back to the default'
          : params.limit === 0
            ? 'no limit'
            : `${params.limit} wakes in a row`
      await forkRequireOwnerPerson(ctx, 'wake-limit', params, `${params.target}: ${limit}.`)
      return forkSetWakeLimit(ctx.runtime, params.target, params.limit)
    }
  })
] as const
