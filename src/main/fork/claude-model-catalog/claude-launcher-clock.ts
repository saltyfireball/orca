// Fork (BAD-2062): a launch command whose Claude Code file cannot be found (a version manager's
// shim, a script that picks the CLI as it runs) looks unchanged after an update, so its catalog
// stamp carries a 15-minute clock and the list is read again.
import {
  fileIdentity,
  resolveCommandPaths,
  type CommandStampInput
} from '../../native-chat/agent-model-catalog/agent-command-paths'
import {
  launchWrapperTarget,
  MAX_WRAPPER_BYTES
} from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { EXPIRING_AGENT_MODEL_LISTING_TTL_MS } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'

/** Empty when the stamp already watches the CLI's own file. */
export async function claudeLauncherClock(input: CommandStampInput): Promise<string> {
  const { executable, script } = await resolveCommandPaths(input)
  const entry = await fileIdentity(script ?? executable)
  if (!entry) {
    return ''
  }
  const wrapped = await launchWrapperTarget(entry, input.env.HOME)
  const cli = wrapped ? await fileIdentity(wrapped) : entry
  // Every install keeps the CLI under a claude path; a file this small is another script.
  const watched = cli !== null && cli.size > MAX_WRAPPER_BYTES && /claude/i.test(cli.target)
  return watched ? '' : `:${Math.floor(Date.now() / EXPIRING_AGENT_MODEL_LISTING_TTL_MS)}`
}
