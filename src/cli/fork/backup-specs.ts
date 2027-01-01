// BAD-2358 (FORK.md "Backup of Orca's own state"): `orca backup`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'
import { STATE_BACKUP_KEEP_DEFAULT, STATE_BACKUP_LEFT_OUT } from '#shared/fork/state-backup'
import { CALLER_REASON_FLAG } from './caller-reason'

const PERSON_NOTE = "An agent's command waits for a person's yes in Orca."

export const FORK_BACKUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['backup', 'status'],
    summary: "Show whether Orca's own state is backed up, and how the last backup went",
    usage: 'orca backup status [--environment <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [STATE_BACKUP_LEFT_OUT],
    examples: ['orca backup status']
  },
  {
    path: ['backup', 'on'],
    summary: 'Back up chats, bots, automations and settings to a folder once a day, encrypted',
    usage: 'orca backup on <folder> [--keep <n>] [--environment <name>] [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG, 'folder', 'keep'],
    positionalArgs: ['folder'],
    notes: [
      'The first time it prints the key, once. A backup cannot be opened without it, so keep it somewhere else.',
      'The folder must exist; pick one on another disk or a synced folder. Orca never makes it, so a disk that is not connected is said and not written beside.',
      `The newest ${STATE_BACKUP_KEEP_DEFAULT} are kept unless you say otherwise. Only files this Orca wrote are ever removed.`,
      PERSON_NOTE,
      STATE_BACKUP_LEFT_OUT
    ],
    examples: ['orca backup on /Volumes/Spare/orca --keep 14']
  },
  {
    path: ['backup', 'off'],
    summary: 'Stop the daily backup; the files and the key stay',
    usage: 'orca backup off [--environment <name>] [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG],
    notes: [PERSON_NOTE],
    examples: ['orca backup off']
  },
  {
    path: ['backup', 'now'],
    summary: 'Make a backup now',
    usage: 'orca backup now [--environment <name>] [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG],
    notes: ['`orca backup status` says how it went.', PERSON_NOTE],
    examples: ['orca backup now']
  },
  {
    path: ['backup', 'key'],
    summary: 'Show the key that opens the backups, or make a new one',
    usage: 'orca backup key [--new] [--environment <name>] [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG, 'new'],
    notes: ['Backups made before a new key open only with the earlier one.', PERSON_NOTE],
    examples: ['orca backup key', 'orca backup key --new']
  },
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
