// BAD-1192: a pane Orca starts with Claude runs a shell first, whose startup files can export a
// token again after Orca cleaned the env. The pane carries which auth its account sets; the pane's
// `claude` function applies it once those files have run.
import type { ClaudeEnvPatch } from '../../claude-accounts/runtime-auth/environment'
import {
  CLAUDE_PANE_LAUNCH_AUTH_ENV,
  CLAUDE_PANE_LAUNCH_AUTH_NONE,
  CLAUDE_PANE_LAUNCH_AUTH_VALUE_ENV
} from '../../../shared/fork/claude-launch-auth'

/** `env` plus the launch marker: the account's own variable and value, or `none`. */
export function withClaudePaneLaunchAuth(
  env: Record<string, string>,
  patch: ClaudeEnvPatch
): Record<string, string> {
  const next = { ...env }
  delete next[CLAUDE_PANE_LAUNCH_AUTH_VALUE_ENV]
  const own = (['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'] as const).find((key) => patch[key])
  if (own) {
    next[CLAUDE_PANE_LAUNCH_AUTH_ENV] = own
    next[CLAUDE_PANE_LAUNCH_AUTH_VALUE_ENV] = patch[own] ?? ''
  } else {
    next[CLAUDE_PANE_LAUNCH_AUTH_ENV] = CLAUDE_PANE_LAUNCH_AUTH_NONE
  }
  return next
}
