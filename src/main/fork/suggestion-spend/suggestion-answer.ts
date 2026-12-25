// Suggestion spend (FORK.md "Spend caps for every agent", BAD-2109): the text and the token counts
// in what a suggestion's own agent run printed. Pure.
import { FORK_USAGE_NO_TOKENS, type ForkUsageTokens } from '../../../shared/fork/usage-ledger'
import { codexTotalsToLedgerTokens } from '../usage-ledger/transcript-usage'

export type SuggestionUsage = { model: string | null; tokens: ForkUsageTokens }
/** `text` is null when the run printed its events but no answer. */
export type SuggestionAnswer = { text: string | null; usage: SuggestionUsage[] }

const USAGE_ARGS: Record<string, string> = { claude: '--output-format json', codex: '--json' }

/** The arguments that make a predictor print its usage, or null for one that never reports it. */
export function suggestionUsageArgs(agentId: string): string | null {
  return Object.hasOwn(USAGE_ARGS, agentId) ? USAGE_ARGS[agentId] : null
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0

function rowsOf(output: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = []
  for (const line of output.split('\n')) {
    if (line.trimStart().startsWith('{')) {
      try {
        const row = record(JSON.parse(line))
        if (row) {
          rows.push(row)
        }
      } catch {
        // A cut or foreign line says nothing.
      }
    }
  }
  return rows
}

function claudeUsage(row: Record<string, unknown>): SuggestionUsage[] {
  const models = Object.entries(record(row.modelUsage) ?? {})
  const hourWrites = count(record(record(row.usage)?.cache_creation)?.ephemeral_1h_input_tokens)
  return models.map(([model, raw]) => {
    const usage = record(raw)
    const cacheWriteTokens = count(usage?.cacheCreationInputTokens)
    return {
      model,
      tokens: {
        ...FORK_USAGE_NO_TOKENS,
        inputTokens: count(usage?.inputTokens),
        outputTokens: count(usage?.outputTokens),
        cacheReadTokens: count(usage?.cacheReadInputTokens),
        cacheWriteTokens,
        // The one-hour split is given for the run as a whole, not per model.
        cacheWrite1hTokens: models.length === 1 ? Math.min(hourWrites, cacheWriteTokens) : 0
      }
    }
  })
}

/** Output that is not the agent's JSON (a wrapper that drops the arguments) is the text itself. */
export function readSuggestionAnswer(
  agentId: string,
  model: string,
  output: string
): SuggestionAnswer {
  const rows = suggestionUsageArgs(agentId) === null ? [] : rowsOf(output)
  if (agentId === 'claude') {
    const result = rows.findLast((row) => row.type === 'result')
    if (result) {
      const text = typeof result.result === 'string' && result.is_error !== true
      return { text: text ? String(result.result) : null, usage: claudeUsage(result) }
    }
  }
  if (agentId === 'codex' && rows.some((row) => typeof row.type === 'string')) {
    const message = rows
      .map((row) => (row.type === 'item.completed' ? record(row.item) : null))
      .findLast((item) => item?.type === 'agent_message')
    const usage = rows.flatMap((row) => {
      const tokens = row.type === 'turn.completed' ? codexTotalsToLedgerTokens(row.usage) : null
      return tokens ? [{ model, tokens }] : []
    })
    return { text: typeof message?.text === 'string' ? message.text : null, usage }
  }
  return { text: output, usage: [] }
}
