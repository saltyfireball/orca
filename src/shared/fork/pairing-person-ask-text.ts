// BAD-1746 (FORK.md "Person-approval questions say who, what and why"): the words of a person
// question: who asks (the asking chat's bot and title before the agent marker), what it touches (by
// name, the raw id on a secondary line) and the reason the agent gave, shown as its own words. The
// desktop dialog and the owner notice read the same model. Pure, shared by main and the CLI.
import type { PairingPersonAction } from './pairing-person'

/** The most of an agent's reason the question shows. */
export const PAIRING_PERSON_REASON_MAX_LENGTH = 300
/** The most the RPC takes; the host shortens it to the cap above. */
export const PAIRING_PERSON_REASON_WIRE_MAX_LENGTH = 2000

/** The action as the rest of a sentence after "wants to". */
export const PAIRING_PERSON_ACTION_VERB: Record<PairingPersonAction, string> = {
  'pair-link': 'make a pairing link (access to this computer)',
  'pair-desktop-control': 'make a pairing link that also controls this desktop',
  'pair-mobile': 'make a phone pairing code',
  'approve-device': 'approve a waiting device',
  'resume-all': 'release Pause all',
  'command-guard-rule': 'change a command guard rule',
  'guard-setting':
    'change an owner-only setting (one that limits agents, or an address or command the app uses)',
  'deny-device': 'deny a waiting device',
  'revoke-device': 'remove a paired device',
  'keep-device': 'choose whether a paired device keeps its access when nobody uses it',
  'state-backup': "change the backup of Orca's own state, make one, or see its key",
  'reset-bot-homes': "clear a paired computer's bot-homes claim",
  'guard-resume': 'lift a guard pause',
  'guard-cap': "change a chat's or a Run's spend cap",
  'automation-cap': "change an automation's spend caps",
  'wake-limit': 'change how often a chat may be woken with no person there',
  'bot-resume': 'resume a paused bot',
  'bot-pause': 'pause a bot, which drops its unread requests',
  'agent-restart': 'restart the agent of another chat',
  'automation-change': "change or run an automation the agent's own bot or chat did not make",
  'automation-switch-on': 'switch an automation back on that a person switched off',
  'automation-switched-off': 'run an automation, or make it again, after a person switched it off',
  'spend-usage-reset': "spend one of an account's usage resets, which does not come back",
  'inbox-resume': 'resume a chat a person paused in the Decision inbox',
  'inbox-source': 'answer or take off a Decision inbox row a cap on agents raised',
  'bot-approvers':
    "let everyone on a bot's Who can ask list approve its tool requests from Telegram or Feishu or Lark",
  'server-update': 'install a build of Orca on a server, or roll one back',
  'worktree-move-begin': 'move a workspace onto this host with its review base',
  'telegram-bot': "change or read a bot's Telegram connection",
  'host-update': 'install a build of Orca on this host through its updater',
  'discord-bot': "change or read a bot's Discord connection",
  'connector-setup': "change a bot's GitHub, Linear, Slack, Lark or Teams connection",
  'agent-cli-update': 'install a new build of an agent CLI on this host',
  'workspace-cleanup': 'change workspace cleanup or delete old Orca chats',
  'chat-permission': "widen a chat's permission mode",
  'managed-server': 'update, roll back, recover, stop or unlink a server this computer deployed',
  'managed-runtime': "install or remove Orca's own copy of an agent on this host",
  'bot-post-owner': "post into the owner's chat-app DM as a bot",
  'bot-chat-act': 'post, edit, delete or react in a connected app (Slack, Linear, GitHub) as a bot',
  'connector-file-out': "send a file from outside the chat's workspace to a chat app",
  'cloud-invite-revoke': 'revoke a Blackfish Cloud invite, which signs that person out everywhere',
  'repo-gh-account': 'choose which GitHub login a project acts as',
  'run-approved-setup': "run a workspace's orca.yaml setup that nobody approved on this computer",
  'custom-acp-agent': "save the program a custom ACP agent's chats and bots run, or its env",
  'continue-limited-agents':
    'continue the chats and terminals a usage limit stopped on the account now selected',
  'github-review': 'review a GitHub pull request with your login',
  'pr-merge': 'merge a pull request or merge request, or change its auto-merge, with your login',
  'computer-foreground': 'bring an app to the front and use your own keyboard and pointer in it',
  'browser-tab': 'use a browser tab it did not open, or read its cookies'
}

/** What a question names: the thing by its name, and its id for the secondary line. */
export type PairingPersonTarget = { label: string; id?: string }

export type PairingPersonAskText = {
  action: PairingPersonAction
  /** How the host knows it is an agent: the marker, the terminal or the process tree. */
  askedBy: string
  /** The asking chat or terminal by name, when the host knows it. */
  asker?: string | null
  target?: PairingPersonTarget | null
  /** The ids and flags of the request: the secondary line. */
  detail: string
  /** The agent's own words, already cleaned by forkPersonAskReason. */
  reason?: string | null
}

/** Control, zero-width and direction-override characters, which would hide or reorder the words
 *  of a reason or a name in the question. */
export const PERSON_ASK_HIDDEN_CHARACTERS =
  // oxlint-disable-next-line no-control-regex -- matching control characters is the point.
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g

/** An agent's reason as one plain line: no control or direction characters, spaces folded, capped.
 *  Null when nothing is left. */
export function forkPersonAskReason(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const plain = raw.replace(PERSON_ASK_HIDDEN_CHARACTERS, ' ').replace(/\s+/g, ' ').trim()
  if (!plain) {
    return null
  }
  const chars = Array.from(plain)
  return chars.length > PAIRING_PERSON_REASON_MAX_LENGTH
    ? `${chars.slice(0, PAIRING_PERSON_REASON_MAX_LENGTH - 3).join('')}...`
    : plain
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** The question in words: `message` reads as a sentence, `reasonLine` is the agent's words or says
 *  none were given, `secondary` holds the ids and how the agent was told apart. */
export function forkPersonAskText(ask: PairingPersonAskText): {
  message: string
  reasonLine: string
  secondary: string
} {
  const who = ask.asker?.trim() || ask.askedBy
  const target = ask.target?.label ? `: ${ask.target.label}` : ''
  const reason = forkPersonAskReason(ask.reason)
  const secondary = [
    ask.target?.id ? `ID: ${ask.target.id}.` : '',
    ask.detail,
    ask.asker ? `Asked by ${ask.askedBy}.` : ''
  ]
    .filter(Boolean)
    // BAD-2078: a detail of several lines keeps what follows off its last one.
    .join(ask.detail.includes('\n') ? '\n' : ' ')
  return {
    message: `${capitalized(who)} wants to ${PAIRING_PERSON_ACTION_VERB[ask.action]}${target}.`,
    reasonLine: reason
      ? `Reason given (the agent's own words, not checked by Orca): "${reason}"`
      : 'No reason given.',
    secondary
  }
}

/** One line for a notice where the dialog does not show (a phone, a webhook). */
export function forkPersonAskNoticeBody(ask: PairingPersonAskText): string {
  const text = forkPersonAskText(ask)
  return `${text.message} ${text.reasonLine} Answer it in the Orca window on this computer.`
}
