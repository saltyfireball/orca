// BAD-1957 (FORK.md "Blackfish Cloud sign-in by invite"): `orca cloud invite add|list|revoke`, and
// `orca cloud release-install` (BAD-2048).
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import { CALLER_REASON_FLAG } from './caller-reason'

const SIGNED_IN =
  "Runs as the host's Blackfish Cloud sign-in (cloud provider Blackfish), which must be an owner: an account on the sign-in service's allow-list."
// BAD-1999: the owner's own terminal on this computer only.
const OWNER_ONLY =
  'Only the owner runs it, in their own terminal on this computer: an agent, a paired computer or phone, and a teammate are refused.'

export const FORK_CLOUD_INVITE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['cloud', 'invite', 'add'],
    summary: 'Invite a person to sign in to Blackfish Cloud, by GitHub name, id or email',
    usage: 'orca cloud invite add <github-login|id:<number>|email> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'invitee'],
    positionalArgs: ['invitee'],
    notes: [
      'The person signs in with GitHub. The invite matches their GitHub login, their numeric GitHub id, or any email GitHub has verified for them, and lasts 30 days until they use it.',
      'Once used, they stay able to sign in until the invite is revoked. Sharing a bot with someone makes an invite for them on its own.',
      SIGNED_IN,
      OWNER_ONLY
    ],
    examples: [
      'orca cloud invite add octo-friend',
      'orca cloud invite add friend@example.com --json'
    ]
  },
  {
    path: ['cloud', 'invite', 'list'],
    summary: "List the signed-in owner's Blackfish Cloud invites",
    usage: 'orca cloud invite list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Each invite shows who it names, its state (pending, accepted, expired, revoked), the GitHub login that used it, and whether a bot share made it.',
      SIGNED_IN,
      OWNER_ONLY
    ],
    examples: ['orca cloud invite list', 'orca cloud invite list --json']
  },
  {
    path: ['cloud', 'invite', 'revoke'],
    summary: 'Revoke a Blackfish Cloud invite by its id, or every invite naming a person',
    usage:
      'orca cloud invite revoke <inv_id|github-login|id:<number>|email> [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'target', CALLER_REASON_FLAG],
    positionalArgs: ['target'],
    notes: [
      'A person whose last invite is revoked is signed out of Blackfish Cloud everywhere and cannot sign in again.',
      SIGNED_IN,
      "Only the owner runs it: a paired computer or phone and a teammate are refused, and an agent's revoke waits for a person's yes in Orca."
    ],
    examples: [
      'orca cloud invite revoke octo-friend',
      'orca cloud invite revoke inv_0123456789abcdef'
    ]
  },
  {
    // BAD-2048: the install claim an owner drops so the right install claims its id again.
    path: ['cloud', 'release-install'],
    summary:
      "Drop an Orca install's Blackfish Cloud claim, so the install that owns the id claims it again",
    usage: 'orca cloud release-install <install-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'install'],
    positionalArgs: ['install'],
    notes: [
      "An install id belongs to the first account whose install proves it, or to the owner whose sign-in named it first. When another account holds an install's id (its host gets host_owned_elsewhere), release it here; the install claims it again the next time it asks for a token.",
      "The install id is the id in host-installation.json in that install's Orca data folder.",
      SIGNED_IN,
      OWNER_ONLY
    ],
    examples: ['orca cloud release-install 0123456789abcdef0123']
  }
]
