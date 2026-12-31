import { ORCA_HOST_CREDENTIAL_ENV_KEYS } from '../agent-launch/startup/parent-agent-session-env'

const HOST_CREDENTIALS = new Set<string>(ORCA_HOST_CREDENTIAL_ENV_KEYS)

/** BAD-2309: a copy without the owner token and Orca's own credentials, for Git, whose hooks and
 *  helpers an agent can write. Any case matches: Windows reads one variable in every spelling. */
export function withoutHostCredentials(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env }
  for (const key of Object.keys(next)) {
    if (HOST_CREDENTIALS.has(key.toUpperCase())) {
      delete next[key]
    }
  }
  return next
}
