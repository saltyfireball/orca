// BAD-940: a catalog or command listing runs the CLI outside a chat launch, so it asks here for the
// token a token account signs in with. Without it the CLI reports no credential and the chat says
// the account is signed out although its command answers.
import { applyClaudeEnvPatch } from '../../claude-accounts/runtime-auth/environment'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeConfigDirEnvPatch } from '../../claude/structured/launch/claude-config-dir-pin'

/** The listing's env step: pins the account folder and, for a token account, adds its one variable. */
export async function claudeListingEnvForHome(
  home: string
): Promise<(base: Record<string, string>) => Record<string, string>> {
  const token = (await getClaudeProfileRouter()?.tokenEnvPatchForHome(home)) ?? {}
  return (base) =>
    applyClaudeEnvPatch({ ...base, ...claudeConfigDirEnvPatch(home, { env: base }) }, token)
}
