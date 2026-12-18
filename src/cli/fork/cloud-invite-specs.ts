// BAD-1957 (FORK.md "Blackfish Cloud sign-in by invite"): `orca cloud invite add|list|revoke`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

const SIGNED_IN =
  "Runs as the host's Blackfish Cloud sign-in (cloud provider Blackfish), which must be an owner: an account on the sign-in service's allow-list."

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
      SIGNED_IN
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
      SIGNED_IN
    ],
    examples: ['orca cloud invite list', 'orca cloud invite list --json']
  },
  {
    path: ['cloud', 'invite', 'revoke'],
    summary: 'Revoke a Blackfish Cloud invite by its id, or every invite naming a person',
    usage: 'orca cloud invite revoke <inv_id|github-login|id:<number>|email> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'target'],
    positionalArgs: ['target'],
    notes: [
      'A person whose last invite is revoked is signed out of Blackfish Cloud everywhere and cannot sign in again.',
      SIGNED_IN
    ],
    examples: [
      'orca cloud invite revoke octo-friend',
      'orca cloud invite revoke inv_0123456789abcdef'
    ]
  }
]
