// Token usage (FORK.md, BAD-1367): `orca usage tokens`, through the host's fork.tokenUsage.report.
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalNonNegativeIntegerFlag, getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { formatForkTokens } from '../../shared/fork/usage-ledger'
import { FORK_USAGE_REPORT_HANDLERS } from './usage-report-handlers'
import {
  forkTokenSum,
  forkTokenWindowMs,
  type ForkTokenCounts,
  type ForkTokenModels,
  type ForkTokenUsageMachine,
  type ForkTokenUsageReport,
  type ForkTokenUsageTopRow,
  type ForkTokenUsageWindowReport
} from '../../shared/fork/token-usage'

// The host waits up to a minute for its own scan and for each paired server.
const REPORT_TIMEOUT_MS = 90_000
const LABEL_WIDTH = 30

function cells(counts: ForkTokenCounts): string {
  return [
    counts.messages.toLocaleString('en-US').padStart(8),
    formatForkTokens(counts.input).padStart(8),
    formatForkTokens(counts.cacheRead).padStart(11),
    formatForkTokens(counts.cacheWrite).padStart(12),
    formatForkTokens(counts.output).padStart(8),
    formatForkTokens(forkTokenSum(counts)).padStart(8)
  ].join('')
}

function line(label: string, counts: ForkTokenCounts, indent: number): string {
  const width = LABEL_WIDTH - indent
  const cut = label.length > width ? `${label.slice(0, width - 3)}...` : label
  return `${' '.repeat(indent)}${cut.padEnd(width)}${cells(counts)}`
}

function modelLines(models: ForkTokenModels, indent: number): string[] {
  return Object.entries(models)
    .sort(([, left], [, right]) => forkTokenSum(right) - forkTokenSum(left))
    .map(([model, counts]) => line(model, counts, indent))
}

function topLabel(row: ForkTokenUsageTopRow): string {
  const owner = row.bot ?? 'no bot'
  const item = row.item ? ` #${row.item.number} ${row.item.title}` : ''
  if (row.kind === 'worker') {
    return `worker of ${owner}${item} (${row.taskId ?? row.dispatchId}, ${row.host})`
  }
  if (row.kind === 'chat') {
    const name = row.name ? ` "${row.name}"` : ''
    return `chat of ${owner}${name} (${row.orcaSessionId?.slice(0, 8)}, ${row.host})`
  }
  return `session of ${owner} outside Orca (${row.key.slice(8, 16)}, ${row.host})`
}

function since(window: ForkTokenUsageWindowReport): string {
  const at = new Date(window.sinceMs)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

function windowLines(window: ForkTokenUsageWindowReport): string[] {
  const lines = [
    `Last ${window.label} (since ${since(window)})`,
    `${''.padEnd(LABEL_WIDTH)}${'msgs'.padStart(8)}${'in'.padStart(8)}${'cache read'.padStart(11)}${'cache write'.padStart(12)}${'out'.padStart(8)}${'total'.padStart(8)}`,
    line('All', window.total.total, 0),
    'Hosts',
    ...window.hosts.map((host) => line(host.name, host.total, 2)),
    'Bots'
  ]
  for (const bot of window.bots) {
    lines.push(line(bot.bot ?? '(no bot)', bot.total, 2), ...modelLines(bot.models, 4))
  }
  lines.push('Models', ...modelLines(window.total.models, 2))
  if (window.top.length > 0) {
    lines.push(`Largest ${window.top.length} chats and workers`)
    window.top.forEach((row, index) => {
      const models = Object.keys(row.models).join(', ')
      lines.push(`  ${index + 1}. ${topLabel(row)}`, line(models, row.total, 5))
    })
  }
  return lines
}

function machineWord(machine: ForkTokenUsageMachine): string {
  switch (machine.status) {
    case 'ok':
      return machine.name
    case 'reading':
      return `${machine.name} (still reading its logs the first time; ask again shortly)`
    case 'failed':
      return `${machine.name} (could not read its logs: ${machine.error ?? 'unknown error'})`
    case 'no-probe':
      return `${machine.name} (no token usage in this version)`
    case 'unreachable':
      return `${machine.name} (not answering)`
  }
}

export function formatTokenUsage(report: ForkTokenUsageReport): string {
  const lines = report.bot ? [`Only bot ${report.bot}.`, ''] : []
  for (const window of report.windows) {
    lines.push(...windowLines(window), '')
  }
  if (report.windows.length === 0) {
    lines.push('No machine answered with token counts.', '')
  }
  lines.push(`Machines: ${report.machines.map(machineWord).join(', ')}`)
  return lines.join('\n')
}

function readWindows(value: string | undefined): string[] | undefined {
  if (value === undefined) {
    return undefined
  }
  const labels = value.split(',').map((label) => label.trim())
  if (labels.length > 4 || labels.some((label) => forkTokenWindowMs(label) === null)) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--since takes up to four windows of 1h to 30d, like 24h, 7d or 24h,7d.'
    )
  }
  return labels
}

export const FORK_USAGE_TOKENS_HANDLERS: Record<string, CommandHandler> = {
  'usage tokens': async (ctx) => {
    const windows = readWindows(getOptionalStringFlag(ctx.flags, 'since'))
    const bot = getOptionalStringFlag(ctx.flags, 'bot')
    const top = getOptionalNonNegativeIntegerFlag(ctx.flags, 'top')
    const reply = await ctx.client
      .call<ForkTokenUsageReport>(
        'fork.tokenUsage.report',
        {
          ...(windows ? { windows } : {}),
          ...(bot ? { bot } : {}),
          ...(top !== undefined ? { top: Math.min(top, 100) } : {}),
          ...(ctx.flags.get('local') === true ? { local: true } : {})
        },
        { timeoutMs: REPORT_TIMEOUT_MS }
      )
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca host has no token usage. Update it and try again.'
          )
        }
        throw error
      })
    printResult(reply, ctx.json, formatTokenUsage)
  }
}

/** `usage-report` and `usage tokens` load as one handler group. */
export const FORK_USAGE_HANDLERS: Record<string, CommandHandler> = {
  ...FORK_USAGE_REPORT_HANDLERS,
  ...FORK_USAGE_TOKENS_HANDLERS
}
