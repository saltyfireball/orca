// Token usage (FORK.md, BAD-1367): the report across machines. Each row is one chat, worker or
// other session on one machine and goes into exactly one host and one bot (null for none), so the
// bots of a window always add up to its hosts. Pure, so the desktop, a server and tests share it.
import {
  addForkTokens,
  FORK_NO_TOKENS,
  forkTokenSum,
  type ForkTokenCounts,
  type ForkTokenModels,
  type ForkTokenUsageGroup,
  type ForkTokenUsageMachine,
  type ForkTokenUsageMachineAnswer,
  type ForkTokenUsageReport,
  type ForkTokenUsageRow,
  type ForkTokenUsageTopRow,
  type ForkTokenUsageWindowReport
} from './token-usage'

export type ForkTokenUsageMachineResult = {
  machine: ForkTokenUsageMachine
  answer: ForkTokenUsageMachineAnswer | null
}

function emptyGroup(): ForkTokenUsageGroup {
  return { total: { ...FORK_NO_TOKENS }, models: {} }
}

function addModels(group: ForkTokenUsageGroup, models: ForkTokenModels): void {
  for (const [model, counts] of Object.entries(models)) {
    addForkTokens(group.total, counts)
    group.models[model] ??= { ...FORK_NO_TOKENS }
    addForkTokens(group.models[model], counts)
  }
}

function rowTotal(models: ForkTokenModels): ForkTokenCounts {
  const total = { ...FORK_NO_TOKENS }
  for (const counts of Object.values(models)) {
    addForkTokens(total, counts)
  }
  return total
}

const bySum = (left: ForkTokenUsageGroup, right: ForkTokenUsageGroup): number =>
  forkTokenSum(right.total) - forkTokenSum(left.total)

/** Bot names compare without case, as the bot list shows them. */
export function sameForkBot(left: string | null, right: string): boolean {
  return left !== null && left.toLowerCase() === right.toLowerCase()
}

function windowReport(
  label: string,
  results: readonly ForkTokenUsageMachineResult[],
  bot: string | undefined,
  top: number
): ForkTokenUsageWindowReport | null {
  let sinceMs: number | null = null
  const total = emptyGroup()
  const hosts: ({ name: string } & ForkTokenUsageGroup)[] = []
  const bots = new Map<string | null, ForkTokenUsageGroup>()
  const rows: ForkTokenUsageTopRow[] = []
  for (const { machine, answer } of results) {
    const window = answer?.windows.find((entry) => entry.label === label)
    if (!window) {
      continue
    }
    sinceMs = sinceMs === null ? window.sinceMs : Math.min(sinceMs, window.sinceMs)
    const host = { name: machine.name, ...emptyGroup() }
    for (const row of window.rows) {
      if (bot !== undefined && !sameForkBot(row.bot, bot)) {
        continue
      }
      addModels(total, row.models)
      addModels(host, row.models)
      const group = bots.get(row.bot) ?? emptyGroup()
      addModels(group, row.models)
      bots.set(row.bot, group)
      rows.push(topRow(machine.name, row))
    }
    hosts.push(host)
  }
  if (sinceMs === null) {
    return null
  }
  const named = [...bots.entries()]
    .filter(([name]) => name !== null)
    .map(([name, group]) => ({ bot: name, ...group }))
    .sort(bySum)
  const none = bots.get(null)
  return {
    label,
    sinceMs,
    total,
    hosts,
    bots: none ? [...named, { bot: null, ...none }] : named,
    top: rows
      .sort((left, right) => forkTokenSum(right.total) - forkTokenSum(left.total))
      .slice(0, top)
  }
}

function topRow(host: string, row: ForkTokenUsageRow): ForkTokenUsageTopRow {
  return { ...row, host, total: rowTotal(row.models) }
}

export function buildForkTokenUsageReport(input: {
  now: number
  labels: readonly string[]
  results: readonly ForkTokenUsageMachineResult[]
  bot?: string
  top: number
}): ForkTokenUsageReport {
  const windows = input.labels.flatMap((label) => {
    const report = windowReport(label, input.results, input.bot, input.top)
    return report ? [report] : []
  })
  return {
    now: input.now,
    bot: input.bot ?? null,
    machines: input.results.map((result) => result.machine),
    windows
  }
}
