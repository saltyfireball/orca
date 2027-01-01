// SLRM-2271 (FORK.md "Device approval"): `orca devices`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import { CALLER_REASON_FLAG } from './caller-reason'

const TARGET_NOTE =
  'A target is the approval code the waiting device shows, or a device id from `orca devices list` (a unique prefix of 6 or more characters is enough).'
const HOST_NOTE =
  'Runs against this machine; --environment <name> acts on a paired server instead, from any approved desktop.'

export const FORK_DEVICE_APPROVAL_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['devices', 'list'],
    summary: 'List paired devices and whether each is approved or waiting',
    usage: 'orca devices list [--environment <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Device approval is off by default. Turn it on with `orca settings set forkDeviceApproval true` (on the server, or with --environment); a device paired after that waits until it is approved.',
      'A device nobody uses for 90 days loses its access, 14 days after a warning. ACCESS shows when. `orca devices approve` lets it back in.',
      'Devices that were already paired when approval was turned on stay approved. A phone or re-keyed install paired through an approved device is approved with it.',
      HOST_NOTE
    ],
    examples: ['orca devices list', 'orca devices list --environment build-box']
  },
  {
    path: ['devices', 'approve'],
    summary: 'Approve a waiting device so it can use this host',
    usage: 'orca devices approve <target> [--environment <name>] [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG, 'target'],
    positionalArgs: ['target'],
    notes: [
      'Check that the code matches the one the new device shows before approving it.',
      TARGET_NOTE,
      HOST_NOTE
    ],
    examples: ['orca devices approve K7MQ-4PXA']
  },
  {
    path: ['devices', 'deny'],
    summary: 'Refuse a waiting device and remove its pairing',
    usage: 'orca devices deny <target> [--environment <name>] [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG, 'target'],
    positionalArgs: ['target'],
    notes: [
      'The pairing link it used stops working; it has to pair again.',
      TARGET_NOTE,
      HOST_NOTE
    ],
    examples: ['orca devices deny K7MQ-4PXA']
  },
  {
    path: ['devices', 'revoke'],
    summary: 'Remove a paired device, approved or not, and anything paired through it',
    usage: 'orca devices revoke <target> [--environment <name>] [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG, 'target'],
    positionalArgs: ['target'],
    notes: ['Its open connections close at once.', TARGET_NOTE, HOST_NOTE],
    examples: ['orca devices revoke 3f2a9c']
  },
  {
    path: ['devices', 'keep'],
    summary: 'Keep a paired device, however long nobody uses it',
    usage: 'orca devices keep <target> [--off] [--environment <name>] [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG, 'target', 'off'],
    positionalArgs: ['target'],
    notes: [
      'A paired server is kept unless you pass --off. With --off the 90 days count from now.',
      TARGET_NOTE,
      HOST_NOTE
    ],
    examples: ['orca devices keep 3f2a9c', 'orca devices keep 3f2a9c --off']
  },
  {
    path: ['devices', 'bot-homes'],
    summary: 'List the bot-home claims on this host and any announce one refused',
    usage: 'orca devices bot-homes [--environment <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'A paired computer tells a server its bot homes; the first paired device to do so owns that installation. A computer that paired again under a new device id is refused until the claim is reset.',
      HOST_NOTE
    ],
    examples: ['orca devices bot-homes --environment build-box']
  },
  {
    path: ['devices', 'reset-bot-homes'],
    summary:
      "Clear an installation's bot-home claim so the next paired computer to announce is taken",
    usage:
      'orca devices reset-bot-homes <installation> [--environment <name>] [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG, 'installation'],
    positionalArgs: ['installation'],
    notes: [
      'Owner only, run on that host (a paired computer is refused). Run it after a computer paired again while its old pairing is still listed. The stored homes stay for cleanup until the next announce replaces them.',
      'The installation id is the one `orca devices bot-homes` or the refused cleanup names.',
      HOST_NOTE
    ],
    examples: ['orca devices reset-bot-homes 3f2a9c1e-0000-0000-0000-000000000000']
  }
]
