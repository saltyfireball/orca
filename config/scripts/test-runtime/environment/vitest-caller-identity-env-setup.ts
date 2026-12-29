// Workers clear the launching terminal's Orca identity too, for runs that skip run-vitest.mjs.
import './remove-live-orca-env.mjs'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../../src/shared/fork/pairing-person'

// macOS /etc/zshrc and /etc/bashrc source /etc/{zsh,bash}rc_$TERM_PROGRAM.
for (const name of [
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'TERM_SESSION_ID',
  // Fork: live-session variables upstream's list leaves out.
  'ORCA_APP_VERSION',
  'ORCA_CHAT_SCRATCH_DIR',
  'ORCA_CLAUDE_INJECTED_CONFIG_DIR',
  // BAD-1646: a run from an agent's shell (CLAUDECODE and the like) made the CLI ask for a person.
  ...PAIRING_AGENT_ENV_MARKERS
]) {
  delete process.env[name]
}
