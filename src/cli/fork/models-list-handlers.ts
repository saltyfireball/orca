// BAD-1189 (FORK.md "Claude models follow the account"): `orca models list` reads the host's
// agentSession.modelCatalog, the catalog its pickers show for the account selected there.
// --environment / --pairing-code pick the host, so a paired server answers for its own account.
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
// oxlint-disable-next-line no-restricted-imports -- prints each model's class, not picker sections
import { classifyAgentModels } from '../../shared/agent-session/options/model-catalog/legacy-agent-models'

// The host waits up to 30s for a first listing; leave room past it for the reply.
const LISTING_TIMEOUT_MS = 45_000

export type ModelsListRow = {
  id: string
  label: string
  default: boolean
  /** Folded under More models in the pickers. */
  more: boolean
  /** A short name another row lists by its full id; the pickers show it only while picked. */
  hidden: boolean
  resolvedModel?: string
}

export type ModelsListResult = {
  agent: string
  /** `probe` or `live-session` is a real listing; `unknown` means the host could not read one. */
  origin: AgentSessionModelCatalogResult['origin']
  models: ModelsListRow[]
  fetchedAt?: number
  listingInProgress?: true
  unavailable?: AgentSessionModelCatalogResult['unavailable']
}

export function modelsListResult(
  agent: string,
  catalog: AgentSessionModelCatalogResult
): ModelsListResult {
  const notes = {
    ...(catalog.listingInProgress ? { listingInProgress: true as const } : {}),
    ...(catalog.unavailable ? { unavailable: catalog.unavailable } : {})
  }
  if (catalog.origin === 'unknown') {
    return { agent, origin: 'unknown', models: [], ...notes }
  }
  const { legacy, hidden } = classifyAgentModels(agent, catalog.models)
  return {
    agent,
    origin: catalog.origin,
    fetchedAt: catalog.fetchedAt,
    models: catalog.models.map((model) => ({
      id: model.id,
      label: model.label,
      default: model.isDefault,
      more: legacy.has(model.id),
      hidden: hidden.has(model.id),
      ...(model.resolvedModel ? { resolvedModel: model.resolvedModel } : {})
    })),
    ...notes
  }
}

export function formatModelsList(result: ModelsListResult): string {
  if (result.origin === 'unknown') {
    const why = result.unavailable
      ? ` (${result.unavailable.reason})`
      : result.listingInProgress
        ? ' (its listing is still running; try again)'
        : ''
    return `This host could not list ${result.agent} models for its selected account${why}. Any model id the agent accepts still works with --model.`
  }
  const width = Math.max(...result.models.map((row) => row.id.length), 2)
  const lines = result.models.map((row) => {
    const marks = [
      row.default ? 'default' : '',
      row.more ? 'more' : '',
      row.hidden ? 'hidden' : ''
    ].filter(Boolean)
    return `${row.id.padEnd(width)}  ${row.label}${marks.length ? `  (${marks.join(', ')})` : ''}`
  })
  return [`${result.agent} models for the account selected on this host:`, ...lines].join('\n')
}

export const FORK_MODELS_LIST_HANDLERS: Record<string, CommandHandler> = {
  'models list': async (ctx) => {
    const agent = getOptionalStringFlag(ctx.flags, 'agent') ?? 'claude'
    const answer = await ctx.client
      .call<AgentSessionModelCatalogResult>(
        'agentSession.modelCatalog',
        { agent, waitForListing: true },
        { timeoutMs: LISTING_TIMEOUT_MS }
      )
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This Orca host cannot list agent models; it needs a newer build.'
          )
        }
        throw error
      })
    printResult(
      { ...answer, result: modelsListResult(agent, answer.result) },
      ctx.json,
      formatModelsList
    )
  }
}
