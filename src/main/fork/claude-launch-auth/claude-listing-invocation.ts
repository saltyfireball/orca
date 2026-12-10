// Fork hook for claude-model-catalog-probe.ts, which sits at max-lines (BAD-1640): one call in place
// of upstream's resolveClaudeStructuredInvocation for an account folder's listing. The folder's
// environment comes from `claudeListingEnvForHome` (a token account's value, BAD-906), and System
// default with no login of its own lists on the shell's token (BAD-1202, FORK.md).
import { resolveClaudeStructuredInvocation } from '../../claude/structured/launch/claude-structured-launch-resolution'
import {
  resolveClaudeChildEnvSources,
  type ClaudeChildEnvSources
} from '../../claude/structured/launch/claude-structured-child-env'
import { assertStructuredAgentResolutionCurrent } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { claudeListingEnvForHome } from '../claude-token-accounts/claude-token-probe-env'
import { restoreShellClaudeAuthForHome } from './claude-system-shell-auth'

export async function forkClaudeListingInvocation(
  deps: Parameters<typeof resolveClaudeStructuredInvocation>[0],
  home: string,
  resolvedSources?: ClaudeChildEnvSources
): ReturnType<typeof resolveClaudeStructuredInvocation> {
  const sources = resolvedSources ?? (await resolveClaudeChildEnvSources(deps))
  const decorate = await claudeListingEnvForHome(home)
  assertStructuredAgentResolutionCurrent(deps.operation)
  const invocation = await resolveClaudeStructuredInvocation(deps, decorate, sources)
  await restoreShellClaudeAuthForHome(invocation.env, sources, home)
  return invocation
}
