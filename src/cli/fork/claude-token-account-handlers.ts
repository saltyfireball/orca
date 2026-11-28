// BAD-906 (FORK.md): `orca account add --token-kind ... --token-command ...` saves a Claude account
// that signs in from a token or key its command prints, so a server can be set up without its UI.
// The value is never an argument, never printed and never saved: only the command is.
import type { HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { formatAccountsBlock } from '../accounts/account-list-format'
import type { ClaudeRateLimitAccountsState } from '../../shared/agent-accounts/managed-account-types'
import {
  CLAUDE_TOKEN_KINDS,
  isClaudeTokenKind,
  type ForkClaudeTokenAddParamsValue
} from '../../shared/fork/claude-token-accounts'

export function isClaudeTokenAccountAdd(flags: ReadonlyMap<string, string | boolean>): boolean {
  return flags.has('token-kind') || flags.has('token-command')
}

function explainRefusal(error: unknown): unknown {
  if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
    return new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot add token accounts. It needs a Blackfish build with BAD-906.'
    )
  }
  return error
}

export async function addClaudeTokenAccountFromCli({ client, flags, json }: HandlerContext) {
  const agent = getOptionalStringFlag(flags, 'agent') ?? 'claude'
  if (agent !== 'claude') {
    throw new RuntimeClientError('invalid_argument', 'Token accounts are only for --agent claude.')
  }
  const kind = getRequiredStringFlag(flags, 'token-kind')
  if (!isClaudeTokenKind(kind)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--token-kind must be ${CLAUDE_TOKEN_KINDS.join(' or ')}.`
    )
  }
  const params: ForkClaudeTokenAddParamsValue = {
    name: getRequiredStringFlag(flags, 'label'),
    kind,
    command: getRequiredStringFlag(flags, 'token-command'),
    ...(flags.get('select') === true ? { select: true } : {})
  }
  const response = await client
    .call<ClaudeRateLimitAccountsState>('fork.claudeTokenAccount.add', params, {
      timeoutMs: 120_000
    })
    .catch((error: unknown) => {
      throw explainRefusal(error)
    })
  printResult(response, json, (state) => formatAccountsBlock('Claude', state))
}

/** Runs each token account's command on the host, so the list can say whether it answered. */
export async function checkClaudeTokenAccountsFromCli(
  { client }: HandlerContext,
  state: ClaudeRateLimitAccountsState
): Promise<ClaudeRateLimitAccountsState> {
  if (!state.accounts.some((account) => account.tokenAuth)) {
    return state
  }
  try {
    return (await client.call<ClaudeRateLimitAccountsState>('fork.claudeTokenAccount.check', {}))
      .result
  } catch {
    // An older host has no check; its list still shows each account's kind.
    return state
  }
}
