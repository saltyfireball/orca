// Fork hooks for tui-agent-config.ts (FORK.md "Custom ACP agents"). That upstream file sits at
// max-lines, so two of its own imports come through here with the fork's entry: one import line
// for three (BAD-1640).
import type { TuiAgentConfigSource } from '../agent-launch/catalog/tui-agent-config-types'

export type { TuiAgent } from '../agent-launch/catalog/tui-agent'
export { MINIMAX_CODE_SUBCOMMANDS } from '../agent-status/process/minimax-code-non-interactive-command'

/** Chat only, never detected or launched in a terminal. */
export const CUSTOM_ACP_TUI: TuiAgentConfigSource = {
  detectCmd: 'orca-custom-acp-agent',
  detectUnsupportedRuntimes: ['darwin', 'linux', 'win32', 'wsl', 'freebsd', 'openbsd'],
  promptInjectionMode: 'stdin-after-start'
}
