// The owner's deputy (BAD-1505, FORK.md "The owner's deputy"): `orca deputy status|log|act`. Every
// call goes to this host, which checks the grant against the calling chat it verifies; `--on` names a
// paired server the host relays an act to over its own pairing.
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalJsonFlag,
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  FORK_DEPUTY_ACT_METHOD,
  FORK_DEPUTY_LOG_METHOD,
  FORK_DEPUTY_STATUS_METHOD
} from '../../shared/fork/deputy-methods'
import {
  FORK_DEPUTY_ACTIONS,
  forkDeputyByLine,
  type ForkDeputyAction,
  type ForkDeputyActResult,
  type ForkDeputyLogEntry,
  type ForkDeputyStatus
} from '../../shared/fork/deputy'

// A relayed bot create waits on the server's template install.
const ACT_TIMEOUT_MS = 120_000

function newerHost(error: unknown): never {
  if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host has no deputy. Update it and try again.'
    )
  }
  throw error
}

function actionOf(value: string): ForkDeputyAction {
  const action = FORK_DEPUTY_ACTIONS.find((entry) => entry === value)
  if (!action) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--action is one of: ${FORK_DEPUTY_ACTIONS.join(', ')}`
    )
  }
  return action
}

function paramsOf(raw: string | undefined): Record<string, unknown> {
  if (raw === undefined) {
    return {}
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new RuntimeClientError('invalid_argument', '--params must be a JSON object.')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RuntimeClientError('invalid_argument', '--params must be a JSON object.')
  }
  return Object.fromEntries(Object.entries(value))
}

/** One deputy act on this host, or relayed by it to the paired server `on`. */
export function callForkDeputyAct(
  client: RuntimeClient,
  action: ForkDeputyAction,
  params: Record<string, unknown>,
  on: string | undefined
): Promise<RuntimeRpcSuccess<ForkDeputyActResult>> {
  return client
    .call<ForkDeputyActResult>(
      FORK_DEPUTY_ACT_METHOD,
      { action, params, ...(on ? { environment: on } : {}) },
      { timeoutMs: ACT_TIMEOUT_MS }
    )
    .catch(newerHost)
}

function statusText(status: ForkDeputyStatus): string {
  if (!status.grant) {
    return 'No deputy. Your owner names one in Settings > Blackfish > Deputy.'
  }
  const by = forkDeputyByLine({ bot: status.grant.bot, ownerName: status.grant.ownerName })
  return `Deputy: ${by}, since ${new Date(status.grant.grantedAt).toISOString()}.${status.you ? ' This chat is the deputy.' : ''}`
}

function logLine(entry: ForkDeputyLogEntry): string {
  const where = entry.environment ? ` on ${entry.environment}` : ''
  const from = entry.relayedFrom ? ` (from ${entry.relayedFrom})` : ''
  const what = entry.target?.name ?? entry.target?.id ?? ''
  const outcome = entry.ok ? '' : ` FAILED: ${entry.error ?? 'unknown error'}`
  return `${new Date(entry.at).toISOString()}  ${forkDeputyByLine(entry)}  ${entry.action}${where}${from}  ${what}${outcome}`
}

export const FORK_DEPUTY_HANDLERS: Record<string, CommandHandler> = {
  'deputy status': async ({ client, json }) => {
    const reply = await client
      .call<ForkDeputyStatus>(FORK_DEPUTY_STATUS_METHOD, {})
      .catch(newerHost)
    printResult(reply, json, statusText)
  },
  'deputy log': async ({ client, flags, json }) => {
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const reply = await client
      .call<{ entries: ForkDeputyLogEntry[] }>(FORK_DEPUTY_LOG_METHOD, limit ? { limit } : {})
      .catch(newerHost)
    printResult(reply, json, (value) =>
      value.entries.length === 0
        ? 'Nothing done under the deputy grant yet.'
        : value.entries.map(logLine).join('\n')
    )
  },
  'deputy act': async ({ client, flags, json }) => {
    const action = actionOf(getRequiredStringFlag(flags, 'action'))
    const params = paramsOf(getOptionalJsonFlag(flags, 'params'))
    const reply = await callForkDeputyAct(
      client,
      action,
      params,
      getOptionalStringFlag(flags, 'on')
    )
    printResult(reply, json, (value) => JSON.stringify(value.result, null, 2))
  }
}
