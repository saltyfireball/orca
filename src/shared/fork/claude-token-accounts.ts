// BAD-906 (FORK.md): a Claude account that signs in from a token instead of a browser login. The
// token or key is read at launch from a command the user sets; only the command is ever saved.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const CLAUDE_TOKEN_KINDS = ['oauth-token', 'api-key'] as const
export type ClaudeTokenKind = (typeof CLAUDE_TOKEN_KINDS)[number]

/** The one variable a token account sets for its own launches; the other three are removed. */
export const CLAUDE_TOKEN_ENV_VAR = {
  'oauth-token': 'CLAUDE_CODE_OAUTH_TOKEN',
  'api-key': 'ANTHROPIC_API_KEY'
} as const satisfies Record<ClaudeTokenKind, string>

export const CLAUDE_TOKEN_KIND_LABEL = {
  'oauth-token': 'subscription token',
  'api-key': 'API key'
} as const satisfies Record<ClaudeTokenKind, string>

export const CLAUDE_TOKEN_COMMAND_MAX_LENGTH = 1000

/** What is saved with the account: the kind and the command, never the value. */
export type ClaudeTokenAuth = {
  kind: ClaudeTokenKind
  command: string
}

/** Whether the account's command answered the last time it ran. Never carries the value. */
export type ClaudeTokenCommandStatus =
  | { state: 'unchecked' }
  | { state: 'ok'; checkedAt: number }
  | { state: 'failed'; checkedAt: number; message: string }

/** `status` is absent from a summary read off a saved account, which has not run its command. */
export type ClaudeTokenAuthSummary = ClaudeTokenAuth & { status?: ClaudeTokenCommandStatus }

export function isClaudeTokenKind(value: unknown): value is ClaudeTokenKind {
  return CLAUDE_TOKEN_KINDS.some((kind) => kind === value)
}

export const ForkClaudeTokenAddParams = lazyZodSchema(() =>
  z.object({
    name: z.string().trim().min(1).max(100),
    kind: z.enum(CLAUDE_TOKEN_KINDS),
    command: z.string().trim().min(1).max(CLAUDE_TOKEN_COMMAND_MAX_LENGTH),
    /** Make it the account new launches on this host use. */
    select: z.boolean().optional()
  })
)
export type ForkClaudeTokenAddParamsValue = z.infer<typeof ForkClaudeTokenAddParams>

export const ForkClaudeTokenSetCommandParams = lazyZodSchema(() =>
  z.object({
    accountId: z.string().trim().min(1).max(512),
    command: z.string().trim().min(1).max(CLAUDE_TOKEN_COMMAND_MAX_LENGTH)
  })
)
