// Server updates (FORK.md, SLRM-2310): `orca servers list|update|rollback`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import { CALLER_REASON_FLAG } from './caller-reason'

const DESKTOP_NOTE =
  'It runs on this desktop, which asks each paired server over its own connection (no SSH); run it without --environment.'

export const FORK_SERVERS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['servers', 'list'],
    aliases: [['servers', 'ls']],
    summary: "List paired servers with their version and whether each is behind this desktop's",
    usage: 'orca servers list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [DESKTOP_NOTE],
    examples: ['orca servers list', 'orca servers list --json']
  },
  {
    path: ['servers', 'update'],
    summary: "Update paired servers to this desktop's version, one at a time",
    usage:
      'orca servers update (--all | <name>...) [--version <x.y.z>] [--now] [--wait <minutes>] [--allow-downgrade] [--reason <text>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      CALLER_REASON_FLAG,
      'server',
      'all',
      'version',
      'now',
      'wait',
      'allow-downgrade'
    ],
    booleanFlags: ['now', 'allow-downgrade'],
    positionalArgs: ['server'],
    variadicPositional: true,
    repeatableFlags: ['server'],
    notes: [
      'Each server downloads the matching Blackfish app (macOS) or server tarball (Linux) from its own release address setting, checks its checksum and, on macOS, its signing certificate, then waits until no turn runs there (--wait, default its own setting, 30 minutes), restarts its service and reports its new version.',
      'The old version is kept beside the new one: if the new one does not come up in time it is put back, and `orca servers rollback <name>` puts it back by hand.',
      '--now restarts without waiting for running turns. A server never goes to an older version without --allow-downgrade.',
      'A server that fails or does not answer is reported and the rest go on.',
      DESKTOP_NOTE
    ],
    examples: [
      'orca servers update --all',
      'orca servers update studio alpha',
      'orca servers update alpha --now',
      'orca servers update --all --version 1.4.261002'
    ]
  },
  {
    path: ['servers', 'rollback'],
    summary: 'Put back the version a paired server ran before its last update',
    usage: 'orca servers rollback <name> [--now] [--wait <minutes>] [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG, 'server', 'now', 'wait'],
    booleanFlags: ['now'],
    positionalArgs: ['server'],
    notes: [
      'The server swaps its install with the one it kept, waits for running turns unless --now, and restarts.',
      DESKTOP_NOTE
    ],
    examples: ['orca servers rollback alpha']
  },
  {
    path: ['servers', 'install-wait'],
    summary: 'Wait until no agent turn runs on this server, before an outside install restarts it',
    usage: 'orca servers install-wait [--wait <minutes>] [--source <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'wait', 'source'],
    notes: [
      "For a script that replaces this server's install and restarts its service itself (the dev build lane runs dotfiles orca-server): run it first. It checks every 2 seconds until no chat the restart would cut is working on a turn or has a running sub-agent or background command, up to --wait minutes (default the server's forkServerUpdateTurnWaitMinutes, 30). A chat that chat survive carries across the restart does not hold it.",
      'Once installs have been held off for forkServerUpdateInstallCapMinutes (120; the clock runs across calls), only a chat inside a tool call holds it: the install goes at the first moment none is.',
      'Exits 0 when nothing holds it; exits 1 with the chats still running when the wait runs out, so the caller can try later. --json prints { outcome: idle | gave-up, busy, chats, waitMinutes, kept, deferredMinutes, capMinutes, capped, passed }.',
      "Each start, go-ahead and give-up is recorded in the server's trace as server_update_install, with the busy, kept and passed chats and the hold at that moment. --source names the caller there.",
      'It runs where the server runs (or pass --environment).'
    ],
    examples: [
      'orca servers install-wait',
      'orca servers install-wait --wait 10 --source dev-lane --json'
    ]
  }
]
