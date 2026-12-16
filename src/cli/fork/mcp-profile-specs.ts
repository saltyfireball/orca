// FORK.md "MCP profiles": `orca mcp-profile list|show|set`, and --mcp-profile on the
// commands that start agents.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import { withForkAgentProfileFlag } from './agent-profile-specs'
import { withForkServiceSendFlag } from './service-send-specs'
import { withForkAutomationOwnerTokenFlag } from './automation-owner-token'
import { withForkChatWaitNote } from './automation-chat-wait'
import { withForkBusyChatFlag } from './automation-busy-chat-flag'
import { withForkAgentWaitUntilFlag } from './agent-wait-settled-flag'

export const FORK_MCP_PROFILE_FLAG = 'mcp-profile'

export const FORK_MCP_PROFILE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['mcp-profile', 'list'],
    summary: 'List the MCP servers Claude would load, and the MCP profiles',
    usage: 'orca mcp-profile list [--folder <path>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'folder'],
    notes: [
      'Reads Claude Code config the way Claude does: user servers, local servers for the folder, and approved .mcp.json servers from the folder up. Nothing is changed.',
      'Without --folder only user servers are listed. Server env, headers and arguments are never shown.',
      'Profiles are set in Settings > Blackfish > MCP profiles. "all" (every server, as stock) and "none" are built in.',
      'Profiles apply to Claude chats and Claude terminals (also on a paired server with --on). Codex and other agents, terminals on remote hosts or in WSL load their servers as usual, and a launch that names a profile for them is refused.'
    ],
    examples: ['orca mcp-profile list', 'orca mcp-profile list --folder /projects/myapp --json']
  },
  {
    path: ['mcp-profile', 'show'],
    summary: "Show a chat's MCP profile and the servers it started with",
    usage: 'orca mcp-profile show <session-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session'],
    positionalArgs: ['session'],
    examples: ['orca mcp-profile show 0b4f2c1e-...']
  },
  {
    path: ['mcp-profile', 'set'],
    summary: "Choose a chat's MCP profile; it applies on the chat's next start",
    usage: 'orca mcp-profile set <session-id> <profile|default> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'session', 'profile'],
    positionalArgs: ['session', 'profile'],
    notes: [
      'A running chat keeps its servers until it next starts (after it sleeps, the app restarts, or it is resumed).',
      '"default" drops the chat\'s own choice so the project and launch defaults decide again.'
    ],
    examples: [
      'orca mcp-profile set 0b4f2c1e-... none',
      'orca mcp-profile set 0b4f2c1e-... default'
    ]
  }
]

const LAUNCH_PATHS = ['agent launch', 'worktree create', 'orchestration worker-start']

const FLAG_NOTE =
  '--mcp-profile <name> picks the MCP profile a Claude chat or Claude terminal starts with (see `orca mcp-profile list`). An unknown name is refused, and so is a launch it cannot apply to (another agent, a remote host or WSL, or worker-start --terminal, whose agent is already running); "all" is never refused.'

/** Adds --mcp-profile to the commands that start agents; one hook on the spec list. */
export function withForkMcpProfileFlag(specs: CommandSpec[]): CommandSpec[] {
  // BAD-687: --profile goes on the same commands, through the same one hook.
  // BAD-742: `orchestration send --as-service` through the same hook.
  // BAD-1129: --owner-token-file on automations create and edit.
  // BAD-1826: --busy-chat on automations create and edit.
  // BAD-1828: --until settled on agent wait.
  // BAD-1861: a chat's wait (--once with no --bot) on automations create.
  return withForkChatWaitNote(
    withForkAgentWaitUntilFlag(
      withForkBusyChatFlag(
        withForkAutomationOwnerTokenFlag(withForkServiceSendFlag(withForkAgentProfileFlag(specs)))
      )
    )
  ).map((spec) =>
    LAUNCH_PATHS.includes(spec.path.join(' '))
      ? {
          ...spec,
          usage: spec.usage.replace(/ \[--json\]$/, ' [--mcp-profile <name>] [--json]'),
          allowedFlags: [...spec.allowedFlags, FORK_MCP_PROFILE_FLAG],
          notes: [...(spec.notes ?? []), FLAG_NOTE]
        }
      : spec
  )
}
