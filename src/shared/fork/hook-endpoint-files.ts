// BAD-2100: the files that tell a terminal's hook script how to reach Orca, which the command guard
// keeps an agent's command from changing. Pure.
import { AGENT_HOOK_ENDPOINT_FILE_NAMES } from '../agent-hook-listener/transport/agent-hook-endpoint-file'

/** `endpoint.curl` is AGENT_HOOK_CURL_CONFIG_FILE_NAME, whose module needs node:fs. */
export const HOOK_ENDPOINT_FILES = [...AGENT_HOOK_ENDPOINT_FILE_NAMES, 'endpoint.curl']

/** What a command can call them: by name, or through the variable every Orca terminal has. */
export const HOOK_ENDPOINT_WORDS = [
  ...HOOK_ENDPOINT_FILES,
  '$ORCA_AGENT_HOOK_ENDPOINT',
  '${ORCA_AGENT_HOOK_ENDPOINT}'
]
