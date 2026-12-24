import { accountFormActsOnServer } from '../fork/server-account-routing'
import { workerCleanupServerFromHere } from '../fork/worker-cleanup-routing'
import { PLUGIN_AUTHORING_KEYS } from '../plugins/plugin-handler-groups'

/** Commands that act only on this machine: dispatch ignores --environment / --pairing-code for them, and help does not offer them. */
export function ignoresRemoteSelection(
  commandPath: readonly string[],
  flags: ReadonlyMap<string, string | boolean> = new Map()
): boolean {
  return (
    // BAD-939: the Claude token account forms act on the named server (FORK.md).
    (commandPath[0] === 'account' && !accountFormActsOnServer(commandPath[1], flags)) ||
    // BAD-1031: a bot's cleanup of one server is asked from here (FORK.md).
    workerCleanupServerFromHere(commandPath, flags) !== null ||
    commandPath[0] === 'auth' ||
    commandPath[0] === 'artifacts' ||
    commandPath[0] === 'environment' ||
    // Google sign-ins belong to this machine's Orca; the handler refuses explicit remote flags.
    commandPath[0] === 'google' ||
    // Paired servers come from the local store; routing SSH lookup would mix two machines in one list.
    commandPath.join(' ') === 'host list' ||
    // Removes ids that `host list` printed from this runtime; an ambient selection must not retarget it.
    commandPath.join(' ') === 'host rm' ||
    commandPath[0] === 'serve' ||
    // BAD-2016: the command runs here, so its build slot is this machine's (FORK.md).
    commandPath.join(' ') === 'gate run' ||
    // Only `--new-window` acts on the local desktop window manager; plain `orca open --environment` reports remote status.
    (commandPath[0] === 'open' && flags?.get('new-window') === true) ||
    // `agent hooks` configures this machine; `status` targets a remote host only when explicitly asked.
    (commandPath[0] === 'agent' &&
      commandPath[1] === 'hooks' &&
      !(
        commandPath[2] === 'status' &&
        (flags?.has('environment') === true || flags?.has('pairing-code') === true)
      )) ||
    // The bridge reaches the Orca its entry pins; an agent's inherited selection must not reroute it.
    (commandPath[0] === 'mcp' && commandPath[1] !== 'list') ||
    commandPath[0] === 'vm' ||
    // Windows belong to this machine's Orca; the handler refuses explicit remote flags.
    commandPath[0] === 'window' ||
    commandPath[0] === 'agent-context' ||
    commandPath[0] === 'profile' ||
    // Authoring works on local files; the handler refuses explicit remote flags.
    PLUGIN_AUTHORING_KEYS.includes(commandPath.join(' ')) ||
    // Skill installs write this machine's agent folders; the handler refuses explicit remote flags.
    (commandPath[0] === 'skills' && ['install', 'update'].includes(commandPath[1] ?? ''))
  )
}
