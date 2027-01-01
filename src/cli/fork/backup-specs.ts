// BAD-2358 (FORK.md "Backup of Orca's own state"): `orca backup`.
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'
import { STATE_BACKUP_LEFT_OUT } from '#shared/fork/state-backup'

export const FORK_BACKUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['backup', 'restore'],
    destructive: true,
    summary: "Put a backup in place of this computer's chats, bots, automations and settings",
    usage: 'orca backup restore <file> [--profile-id <id>]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'file', 'profile-id'],
    positionalArgs: ['file'],
    notes: [
      'Quit Orca first. On a new computer, open Orca once and quit it, so there is a profile to restore to.',
      'It asks for the key, says what it replaces, and asks again before it does. What it replaces is kept in a folder beside it. A wrong key or a damaged file changes nothing.',
      'For a person at a terminal: an agent is refused.',
      STATE_BACKUP_LEFT_OUT
    ],
    examples: ['orca backup restore /Volumes/Spare/orca-backup-2026-11-20T120000.orcabackup']
  }
]
