// BAD-1192 (FORK.md "Claude launches drop the shell's auth"): a Claude chat or pane Orca starts
// runs on its account, never on a token or key the user's shell profile exports. System default
// means the login in the config folder; a token account brings its one variable itself.
import {
  CLAUDE_ENDPOINT_ENV_VARS,
  CLAUDE_INHERITED_AUTH_ENV_VARS
} from '../../../shared/fork/claude-launch-auth'

export { CLAUDE_ENDPOINT_ENV_VARS, CLAUDE_INHERITED_AUTH_ENV_VARS }

const AUTH_HEADERS = /authorization|x-api-key|api-key|bearer/i

function envName(key: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? key.toUpperCase() : key
}

function isAuthEntry(key: string, value: string | undefined, platform: NodeJS.Platform): boolean {
  const name = envName(key, platform)
  return (
    Boolean(value) &&
    (CLAUDE_INHERITED_AUTH_ENV_VARS.includes(name) ||
      (name === 'ANTHROPIC_CUSTOM_HEADERS' && AUTH_HEADERS.test(value ?? '')))
  )
}

/** The auth variables `env` carries, by canonical name, sorted. */
export function claudeAuthEnvNames(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): string[] {
  return [
    ...new Set(
      Object.entries(env)
        .filter(([key, value]) => isAuthEntry(key, value, platform))
        .map(([key]) => envName(key, platform))
    )
  ].sort()
}

/** True when Claude is routed to a gateway or a cloud provider instead of Anthropic's API. */
export function claudeEnvRoutesElsewhere(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): boolean {
  return Object.entries(env).some(
    ([key, value]) =>
      Boolean(value?.trim()) && CLAUDE_ENDPOINT_ENV_VARS.includes(envName(key, platform))
  )
}

/** The auth entries the shell handed a launch: what `stripInheritedClaudeAuth` removes. */
export function inheritedClaudeAuthEntries(
  inherited: Readonly<Record<string, string>>,
  overlay: Readonly<Record<string, string>> | undefined,
  platform: NodeJS.Platform = process.platform
): [string, string][] {
  if (claudeEnvRoutesElsewhere({ ...inherited, ...overlay }, platform)) {
    return []
  }
  return Object.entries(inherited).filter(([key, value]) => isAuthEntry(key, value, platform))
}

/**
 * Remove the auth variables a launch inherited from the shell or Orca's own env, in place, and
 * return their names (never values). `overlay` is the user's Claude env from Orca's settings: a
 * value set there is deliberate and is laid on later, so it stays. Nothing goes when Claude is
 * routed elsewhere (a gateway's token is not an Anthropic login).
 */
export function stripInheritedClaudeAuth(
  inherited: Record<string, string>,
  overlay: Readonly<Record<string, string>> | undefined,
  platform: NodeJS.Platform = process.platform
): string[] {
  const removed = new Set<string>()
  for (const [key] of inheritedClaudeAuthEntries(inherited, overlay, platform)) {
    removed.add(envName(key, platform))
    delete inherited[key]
  }
  return [...removed].sort()
}
