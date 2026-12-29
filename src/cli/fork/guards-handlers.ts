// Agent guards (FORK.md, SLRM-2385): `orca guards`, through the host's fork.guards.* RPC.
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { WAKE_LIMIT_MAX, type ForkWakeLimitResult } from '../../shared/fork/wake-limit'
import { forkCliCallerReport } from './caller-reason'
import {
  AGENT_GUARD_MAX_MESSAGES_PER_HOUR,
  AGENT_GUARD_MAX_RUN_MINUTES,
  agentGuardReasonText,
  type AgentGuardEntry
} from '../../shared/fork/agent-guards'
import type {
  ForkGuardsAutomationCapResult,
  ForkGuardsCapResult,
  ForkGuardsListResult,
  ForkGuardsResumeResult
} from '../../shared/fork/agent-guards-wire'

function incompatible(error: unknown): never {
  if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host has no guards commands. Update it and try again.'
    )
  }
  throw error
}

function ago(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${minutes % 60}m`
}

const money = (usd: number): string => `$${usd.toFixed(2)}`

/** BAD-2129: never $0 for an agent whose spend is not known. */
const spentText = (limit: { spentUsd: number; uncounted?: boolean }): string =>
  limit.uncounted ? 'not counted' : money(limit.spentUsd)

/** BAD-2135: said after an amount that leaves out calls with no price. */
const partlyText = (partial: boolean | undefined): string => (partial ? ' (partly counted)' : '')

/** `chat $1.00/$5.00, run $12.00/$20.00`: every cap that covers the agent with its spend. */
function limitsText(entry: AgentGuardEntry): string {
  const limits = entry.limits ?? []
  return limits.length > 0
    ? limits
        .map(
          (limit) =>
            `${limit.scope} ${spentText(limit)}/${money(limit.capUsd)}${partlyText(limit.partial)}`
        )
        .join(', ')
    : `chat ${spentText({ spentUsd: entry.spentUsd ?? 0, uncounted: entry.uncounted })}/${money(entry.capUsd ?? 0)}${partlyText(entry.partial)}`
}

function state(entry: AgentGuardEntry, now: number): string {
  if (entry.state === 'capped') {
    return `capped ${limitsText(entry)}`
  }
  const what = `${entry.state} (${entry.reason}) ${ago(now - entry.since)}`
  return entry.notInterrupted ? `${what}, not interrupted` : what
}

function table(rows: string[][]): string[] {
  const widths = rows[0].map((_, col) => Math.max(...rows.map((cells) => cells[col].length)))
  return rows.map((cells) =>
    cells
      .map((cell, col) => cell.padEnd(widths[col]))
      .join('  ')
      .trimEnd()
  )
}

/** The cap of a kind and its spend, or a dash for none. */
function windowCell(cap: number, spent: number | null, partial?: boolean): string {
  if (cap <= 0) {
    return '-'
  }
  return `${spent === null ? '' : `${money(spent)}/`}${money(cap)}${partlyText(partial)}`
}

const messageLimitText = (limit: number): string =>
  limit === 0 ? 'group messages not limited' : `group messages ${limit} an hour`

function formatCapSections(result: ForkGuardsListResult): string[] {
  const sections: string[] = []
  if ((result.runs ?? []).length > 0) {
    sections.push(
      '',
      ...table([
        ['RUN', 'NAME', 'AGENTS', 'SPEND'],
        ...(result.runs ?? []).map((run) => [
          run.rootId,
          run.title.slice(0, 40),
          run.uncounted ? `${run.agents} (${run.uncounted} not counted)` : String(run.agents),
          `${money(run.spentUsd)}/${money(run.capUsd)}${partlyText(run.partial)}`
        ])
      ])
    )
  }
  if ((result.automations ?? []).length > 0) {
    sections.push(
      '',
      ...table([
        ['AUTOMATION', 'NAME', 'PER RUN', 'RUN TIME', 'TODAY', '7 DAYS', ''],
        ...(result.automations ?? []).map((row) => [
          row.id,
          row.name.slice(0, 40),
          windowCell(row.runCapUsd, null, row.weekPartial),
          row.runMinutes ? `${row.runMinutes}m` : '-',
          windowCell(row.dayCapUsd, row.daySpentUsd, row.dayPartial),
          windowCell(row.weekCapUsd, row.weekSpentUsd, row.weekPartial),
          [
            row.skipping ? 'skipping runs' : '',
            row.messagesPerHour === undefined ? '' : messageLimitText(row.messagesPerHour)
          ]
            .filter(Boolean)
            .join(', ')
        ])
      ])
    )
  }
  const held = result.wakes?.chats ?? []
  if (sections.length > 0 || hasSpendCap(result)) {
    sections.push('', NOT_COUNTED_NOTE)
  }
  if (held.length > 0) {
    // BAD-2210: a message in the chat, or `orca guards wake-limit`, lets these go.
    sections.push(
      '',
      ...table([
        ['CHAT', 'NAME', 'HELD AT THE WAKE LIMIT'],
        ...held.map((chat) => [
          chat.chatId,
          chat.title.slice(0, 40),
          `after ${chat.count} wakes with no person`
        ])
      ])
    )
  }
  return sections
}

/** BAD-766: what no cap can see, said under every list that shows a cap. */
export const NOT_COUNTED_NOTE =
  'Not counted: agents that report no usage (OpenCode, Pi and other agents, GitHub Copilot terminals), models with no price, terminals on SSH or WSL hosts, workers whose start Orca has no record of (they belong to no Run), and agents on paired servers (ask a server with --environment). A Run lists how many of its agents are not counted. "partly counted" means some of the spend has no price or is not known, so the cap may stop it late or never; a price set under Settings > Blackfish > Usage report counts it.'

function hasSpendCap(result: ForkGuardsListResult): boolean {
  return result.entries.some((entry) => entry.state === 'capped')
}

export function formatGuardsList(result: ForkGuardsListResult): string {
  const sections = formatCapSections(result)
  if (result.entries.length === 0) {
    return ['No agent is warned, paused or capped.', ...sections].join('\n')
  }
  const rows = [
    ['ID', 'AGENT', 'NAME', 'STATE'],
    ...result.entries.map((entry) => [
      entry.id,
      entry.agent,
      entry.title.slice(0, 40),
      state(entry, result.now)
    ])
  ]
  const reasons = result.entries
    .filter((entry) => entry.state !== 'capped')
    .map((entry) => `  ${entry.id}: ${agentGuardReasonText(entry)}`)
  return [...table(rows), ...(reasons.length > 0 ? ['', ...reasons] : []), ...sections].join('\n')
}

/** What a new cap sees of the spend it is to stop. */
function capSeen({ scope, spentUsd, uncounted, partial }: ForkGuardsCapResult): string {
  if (!uncounted && partial) {
    return `${money(spentUsd)} spent since, partly counted: some of the spend has no price, so the cap may stop it late or never`
  }
  if (!uncounted) {
    return `${money(spentUsd)} spent since`
  }
  return scope === 'run'
    ? `${money(spentUsd)} spent since; the spend of ${uncounted} of its agents is not counted`
    : 'not counted: the spend of this agent is not known, so the cap cannot stop it'
}

function requireId(ctx: HandlerContext): string {
  const id = getOptionalStringFlag(ctx.flags, 'id')
  if (!id) {
    throw new RuntimeClientError('invalid_argument', 'Name one: orca guards list shows ids.')
  }
  return id
}

export function parseGuardsUsd(raw: string | undefined): number {
  const usd = raw === undefined ? Number.NaN : Number(raw.trim().replace(/^\$/, ''))
  if (!Number.isFinite(usd) || usd < 0 || usd > 10_000) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Give the cap in USD, from 0 (back to the default) to 10000: orca guards cap <id> <usd>.'
    )
  }
  return usd
}

/** A cap flag: a USD amount from 0, or `default` to follow the setting; undefined when not given. */
export function parseAutomationCapFlag(
  raw: string | undefined,
  flag: string
): number | null | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (raw.trim().toLowerCase() === 'default') {
    return null
  }
  const usd = Number(raw.trim().replace(/^\$/, ''))
  if (!Number.isFinite(usd) || usd < 0 || usd > 10_000) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${flag} takes USD from 0 (no cap) to 10000, or "default".`
    )
  }
  return usd
}

/** BAD-2219: `--time`: whole minutes from 1, or 0 for none. */
export function parseRunTimeFlag(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined
  }
  const minutes = raw.trim() === '' ? Number.NaN : Number(raw.trim())
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > AGENT_GUARD_MAX_RUN_MINUTES) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--time takes whole minutes from 0 (no limit) to ${AGENT_GUARD_MAX_RUN_MINUTES}.`
    )
  }
  return minutes
}

/** BAD-2206: `--messages-per-hour`: a whole number, 0 for no limit, or null for `default`. */
export function parseMessageLimitFlag(raw: string | undefined): number | null | undefined {
  const text = raw?.trim()
  if (text === undefined || text === 'default') {
    return text === undefined ? undefined : null
  }
  const limit = text === '' ? Number.NaN : Number(text)
  if (!Number.isInteger(limit) || limit < 0 || limit > AGENT_GUARD_MAX_MESSAGES_PER_HOUR) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--messages-per-hour takes a whole number from 0 (no limit) to ${AGENT_GUARD_MAX_MESSAGES_PER_HOUR}, or default.`
    )
  }
  return limit
}

function formatWakeLimit(result: ForkWakeLimitResult): string {
  const limit =
    result.limit === null
      ? 'follows the default'
      : result.limit === 0
        ? 'no wake limit'
        : `${result.limit} wakes in a row with no person`
  return `${result.name} (${result.target}): ${limit}. The default is ${result.defaultLimit === 0 ? 'no limit' : result.defaultLimit}.`
}

export const FORK_GUARDS_HANDLERS: Record<string, CommandHandler> = {
  'guards list': async (ctx) => {
    const reply = await ctx.client
      .call<ForkGuardsListResult>('fork.guards.list', {})
      .catch(incompatible)
    printResult(reply, ctx.json, formatGuardsList)
  },
  'guards resume': async (ctx) => {
    const reply = await ctx.client
      .call<ForkGuardsResumeResult>('fork.guards.resume', {
        id: requireId(ctx),
        // BAD-1443: an agent's resume waits for a person.
        ...forkCliCallerReport(ctx.flags)
      })
      .catch(incompatible)
    printResult(reply, ctx.json, (r) =>
      r.outcome === 'resumed' ? `${r.id}: resumed` : `${r.id}: was not paused`
    )
  },
  'guards wake-limit': async (ctx) => {
    const target = getOptionalStringFlag(ctx.flags, 'target')?.trim()
    const raw = getOptionalStringFlag(ctx.flags, 'limit')?.trim()
    const limit = raw === 'default' ? null : raw ? Number(raw) : Number.NaN
    if (
      !target ||
      (limit !== null && (!Number.isInteger(limit) || limit < 0 || limit > WAKE_LIMIT_MAX))
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Give a chat, automation or bot and a whole number from 0 (no limit) to ${WAKE_LIMIT_MAX}, or default: orca guards wake-limit <target> <number|default>.`
      )
    }
    const reply = await ctx.client
      .call<ForkWakeLimitResult>('fork.guards.wakeLimit', {
        target,
        limit,
        ...forkCliCallerReport(ctx.flags)
      })
      .catch(incompatible)
    printResult(reply, ctx.json, formatWakeLimit)
  },
  'guards cap': async (ctx) => {
    const usd = parseGuardsUsd(getOptionalStringFlag(ctx.flags, 'usd'))
    const reply = await ctx.client
      .call<ForkGuardsCapResult>('fork.guards.cap', {
        id: requireId(ctx),
        usd,
        ...(ctx.flags.get('run') === true ? { run: true } : {}),
        ...forkCliCallerReport(ctx.flags)
      })
      .catch(incompatible)
    printResult(reply, ctx.json, (r) => {
      const what = r.scope === 'run' ? `Run ${r.id}` : r.id
      return r.capUsd === null
        ? `${what}: follows the default cap again`
        : `${what}: capped at ${money(r.capUsd)} (${capSeen(r)})`
    })
  },
  'guards automation-cap': async (ctx) => {
    const flag = (name: string) =>
      parseAutomationCapFlag(getOptionalStringFlag(ctx.flags, name), name)
    const run = flag('per-run')
    const day = flag('day')
    const week = flag('week')
    const minutes = parseRunTimeFlag(getOptionalStringFlag(ctx.flags, 'time'))
    const messages = parseMessageLimitFlag(getOptionalStringFlag(ctx.flags, 'messages-per-hour'))
    if ([run, day, week, minutes, messages].every((value) => value === undefined)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Give at least one of --per-run, --day, --week, --time or --messages-per-hour.'
      )
    }
    const reply = await ctx.client
      .call<ForkGuardsAutomationCapResult>('fork.guards.automationCap', {
        id: requireId(ctx),
        ...(run !== undefined ? { run } : {}),
        ...(day !== undefined ? { day } : {}),
        ...(week !== undefined ? { week } : {}),
        ...(minutes !== undefined ? { minutes } : {}),
        ...(messages !== undefined ? { messages } : {}),
        ...forkCliCallerReport(ctx.flags)
      })
      .catch(incompatible)
    const cap = (usd: number): string => (usd > 0 ? `$${usd.toFixed(2)}` : 'none')
    printResult(
      reply,
      ctx.json,
      (r) =>
        `${r.id}: per run ${cap(r.runCapUsd)}, per day ${cap(r.dayCapUsd)}, per 7 days ${cap(r.weekCapUsd)}${r.runMinutes ? `, time limit ${r.runMinutes} min a run` : ''}${r.messagesPerHour === undefined ? '' : `, ${messageLimitText(r.messagesPerHour)}`}`
    )
  }
}
