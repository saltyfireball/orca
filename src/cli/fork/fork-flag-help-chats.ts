// Option text of the fork's chat, bot and profile commands (BAD-764).
// Each line is for `orca <command> --help`; fork-flag-help.ts prints it.
import type { ForkFlagHelp, ForkFlagHelpLine } from './fork-flag-help-line'

const SLEEPER_HELP: ForkFlagHelpLine = [
  '<id>',
  'Chat or terminal agent, as `orca sleepers list` prints it; also accepted positionally'
]
const SESSION_HELP: ForkFlagHelpLine = ['<id>', 'Chat session id; also accepted positionally']
const NAME_HELP: ForkFlagHelpLine = ['<name>', 'Agent profile; also accepted positionally']
const INBOX_ITEM_HELP: ForkFlagHelpLine = [
  '<id>',
  'Chat or terminal agent, as `orca inbox list` prints it; also accepted positionally'
]
const PR_HELP: ForkFlagHelpLine = [
  '<pull-request>',
  'Pull request URL, owner/repo#12 or host/owner/repo#12; also accepted positionally'
]
const OWN_CHAT_HELP: ForkFlagHelpLine = [
  '<id>',
  'Chat session id (inside a chat, defaults to that chat); also accepted positionally'
]
const BOARD_ASK_HELP: ForkFlagHelpLine = [
  '<id>',
  'Ask, as `orca board list` prints it, or a prefix of 4+ characters; also accepted positionally'
]

const OWNER_STEPS_HELP: Record<string, ForkFlagHelpLine> = {
  steps: ['<json|lines>', 'Steps for your owner, written as in --steps-file'],
  'steps-file': ['<file|->', 'Read the steps from a file or stdin (JSON or step: lines)']
}

export const FORK_CHAT_FLAG_HELP: ForkFlagHelp = {
  'models list': {
    agent: ['<agent>', 'Agent whose models to list (default claude)']
  },
  'account which': {
    session: ['<id>', 'Only the chat with this session id']
  },
  'account move': {
    account: [
      '<id|email|system>',
      'Claude account of that host to move to; also accepted positionally'
    ],
    session: ['<id>', 'Chat session id (inside a chat, defaults to that chat)'],
    now: ['', 'Stop a running turn instead of waiting for it to end']
  },
  'agent close': {
    id: ['<id>', 'Orca session ID of the chat (orca_session_id:...)']
  },
  'agent stop': {
    id: ['<id>', 'Orca session ID of the chat (orca_session_id:...)']
  },
  'agent restart': {
    id: ['<id>', 'Orca session ID of the chat (orca_session_id:...)']
  },
  // BAD-1266: continue a chat stopped at its usage limit.
  'chat continue': {
    id: ['<id>', 'Orca session ID of the chat (orca_session_id:...); also accepted positionally'],
    account: ['<id|email|system>', 'Move the Claude chat to this account of that host first'],
    model: ['<id>', "Switch the chat's model first"]
  },
  // BAD-1126: the agent event feed.
  'agent events': {
    since: [
      '<cursor>',
      'Read the entries after this cursor (a `cursor` or `next` from an earlier read)'
    ],
    wait: ['<seconds>', 'Wait up to this long (at most 300) for a matching entry to land'],
    kind: ['<kind>', 'Only finished, question or error entries'],
    agent: ['<agent>', 'Only chat or terminal agents'],
    limit: ['<n>', 'Most entries in one answer (default 100, at most 500)']
  },
  // BAD-873: custom ACP agents.
  'agent custom add': {
    name: ['<name>', 'Lowercase letters, digits and dashes; also accepted positionally'],
    command: ['<program>', 'Absolute path, or a name on PATH, of a program speaking ACP on stdio'],
    arg: ['<arg>', 'One argument for the program; repeat for more, in order'],
    'args-json': ['<json>', 'Arguments as a JSON array of strings, after any --arg'],
    cwd: ['<folder>', "Absolute folder it starts in (default: the chat's workspace)"],
    env: ['<NAME>', 'Variable it gets, valued from this shell; repeat; never NAME=VALUE'],
    'env-file': ['<file>', 'NAME=VALUE lines of variables it gets'],
    'owns-prompt': ['', "It keeps its own persona: a bot sends it Orca's bot rules only"],
    replace: ['', 'Replace a saved agent of the same name']
  },
  'agent custom env set': {
    name: ['<agent>', 'Saved custom agent; also accepted positionally'],
    env: ['<NAME>', 'Variable to add or update, valued from this shell; repeat; never NAME=VALUE'],
    'env-file': ['<file>', 'NAME=VALUE lines of variables to add or update']
  },
  'agent custom env unset': {
    name: ['<agent>', 'Saved custom agent; also accepted positionally'],
    var: ['<NAME>', 'Variable to remove; repeat, or give the names after the agent']
  },
  'agent custom remove': {
    name: ['<name>', 'Saved custom agent to remove; also accepted positionally']
  },
  'bot chats-cleanup': {
    bot: ['<name>', "Only this bot's chats (its name or id)"],
    'dry-run': ['', 'List what would close and why; close nothing'],
    'include-remote': ['', "Also have every paired server close its own bots' chats"]
  },
  'sleepers sleep': {
    id: SLEEPER_HELP,
    'all-idle': ['', 'Sleep every idle chat that is not pinned'],
    'except-visible': ['', 'With --all-idle: leave chats on screen awake']
  },
  'sleepers wake': {
    id: SLEEPER_HELP
  },
  'sleepers pin': {
    id: SLEEPER_HELP
  },
  'sleepers unpin': {
    id: SLEEPER_HELP
  },
  'mcp-profile list': {
    folder: ['<path>', 'Also list the servers Claude would load in this folder']
  },
  'mcp-profile show': {
    session: SESSION_HELP
  },
  'mcp-profile set': {
    session: SESSION_HELP,
    profile: [
      '<name|default>',
      'MCP profile for its next start; default drops its own choice; also accepted positionally'
    ]
  },
  'profiles show': {
    name: NAME_HELP
  },
  'profiles remove': {
    name: NAME_HELP
  },
  'profiles confirm': {
    name: NAME_HELP
  },
  'profiles set': {
    name: NAME_HELP,
    agent: ['<agent>', 'Agent the profile starts; a new profile needs it'],
    model: ['<id>', 'Model it starts on; "" clears it'],
    effort: ['<level>', 'Reasoning effort; "" clears it'],
    'permission-mode': [
      '<mode>',
      'ask, accept-edits, auto or full-access, capped by Settings; "" clears it'
    ],
    'mcp-profile': ['<name>', 'MCP profile it starts with; "" clears it'],
    account: ['<account>', 'Account it starts on (Claude), or system; "" clears it'],
    preamble: ['<text>', 'Text put in front of the prompt or spec; "" clears it'],
    'preamble-file': ['<path>', 'Read the preamble from a file'],
    'when-to-use': ['<text>', 'Note on when to pick this profile; "" clears it']
  },
  'profiles import': {
    path: ['<file-or-folder>', 'Definition file or folder of them; also accepted positionally'],
    agent: ['<agent>', 'Agent of the imported profiles'],
    name: ['<name>', 'Name for the imported profile']
  },
  'inbox answer': {
    id: INBOX_ITEM_HELP,
    text: ['<text>', 'Your answer, sent to the chat unchanged; also accepted positionally']
  },
  'inbox pause': {
    id: INBOX_ITEM_HELP,
    resume: ['', 'Let idle recovery look at the chat again']
  },
  'babysit stop': {
    pr: PR_HELP
  },
  babysit: {
    pr: PR_HELP
  },
  'chat handoff': {
    id: OWN_CHAT_HELP,
    to: ['<codex|claude>', 'Agent that takes the chat over'],
    message: ['<text>', 'What the new agent is asked to do (default: carry on)'],
    fresh: ['', 'Start a new chat even if an earlier one could be continued'],
    stop: ['', 'Stop a running turn first'],
    focus: ['', 'Show the new chat'],
    'dry-run': ['', 'Print the message and start nothing']
  },
  'chat history': {
    id: OWN_CHAT_HELP,
    before: ['<number>', 'Only entries numbered below this one'],
    limit: ['<n>', 'Entries to print (default 20, at most 50)']
  },
  'agent export': {
    id: ['<id>', "The agent's orca_session_id: ID; also accepted positionally"],
    format: ['<md|html|json>', 'File format (default md)'],
    out: ['<file|->', 'Output file, or - to print it (default orca-session-<id>.md here)'],
    redact: ['', 'Remove secrets and home paths from the export'],
    'no-redact': ['', 'Write the export as it is'],
    share: ['', 'Publish the redacted file as an unlisted artifact and print its link']
  },
  'letter send': {
    to: ['<id>', 'Recipient, as `orca letter chats` lists it; also accepted positionally'],
    text: ['<text>', "The letter's text; also accepted positionally"],
    cite: ['<letter-id>', 'Earlier letter between the two chats that this one answers'],
    host: ['<server>', 'Paired server (id or name) the recipient runs on']
  },
  'letter list': {
    chat: ['<id>', 'Letters of this chat (default: the chat that runs it)']
  },
  'board add': {
    type: ['<REVIEW|DECIDE|DO>', 'Kind of ask; also accepted positionally'],
    title: ['<text>', "The ask's title; also accepted positionally"],
    body: ['<text>', "The ask's details, such as a link or the options"]
  },
  'board list': {
    all: ['', 'Also list the asks closed in the last week']
  },
  'board done': {
    id: BOARD_ASK_HELP,
    note: ['<text>', 'Note kept with the ask']
  },
  'board back': {
    id: BOARD_ASK_HELP,
    note: [
      '<text>',
      'What the chat that filed it should do, sent as a message; also accepted positionally'
    ]
  },
  'quick-task': {
    text: ['<text>', 'The task for the router bot; also accepted positionally']
  },
  'bot set': {
    bot: ['<name>', 'Bot to set (name or id)'],
    all: ['', 'Set every bot on the host'],
    agent: ['<agent>', 'With --all: only bots of this agent; with --bot: move it to this agent'],
    model: ['<id>', 'Model its new chats start on'],
    effort: ['<level>', 'Reasoning effort its new chats start on'],
    clear: ['', 'Remove the choice, so new chats start on the native chat defaults'],
    'code-work': ['<self|workers|default>', 'Who does repo code work: the bot or worker agents'],
    questions: ['<chat|needs-you|default>', 'Where it asks its owner: the chat, or Needs you too'],
    'all-bots': ['', 'With --code-work or --questions: every bot without its own answer'],
    name: ['<new>', 'With --bot: rename it; it keeps its id, home and chats'],
    pause: ['', 'With --bot: pause it, dropping its unread requests (--yes when there are any)'],
    resume: ['', 'With --bot: resume it and deliver the mail held while paused'],
    yes: ['', 'Pause even though unread requests are dropped (they are lost)'],
    purpose: ['<text>', "With --bot: what it is for, written as SOUL.md's first paragraph"],
    'purpose-file': ['<path>', 'Read the purpose from a file (relative to this folder)'],
    color: ['<color>', 'With --bot: its sidebar row color (a palette name, #hex or none)'],
    'tidy-up': [
      '<on|off|night|week>',
      'With --bot: its overnight memory Tidy-up on, off, or its pace'
    ],
    approvers: ['<owner|everyone>', 'With --bot: who approves its chat-app tool requests']
  },
  'bot show': {
    bot: ['<name>', 'Bot to show (name or id)']
  },
  'bot connect': {
    bot: ['<name>', 'Bot to link (name or id)'],
    all: ['', 'Link every bot of the computer asked'],
    linear: ['', 'Link the Linear workspaces only'],
    github: ['', 'Link the GitHub account only']
  },
  'bot item add': OWNER_STEPS_HELP,
  'bot item set': OWNER_STEPS_HELP,
  'bot item answer': {
    id: ['<id>', 'Item number or id; also accepted positionally'],
    text: ['<text>', 'The answer or comment'],
    'text-file': ['<path|->', 'Read the text from a file or stdin'],
    question: ['<eN>', 'Answer this question only, e.g. e12'],
    plain: ['', 'Comment without answering the question'],
    bot: ['<name>', 'Refuse an item of any other bot'],
    'request-id': ['<id>', 'A retry with the same id returns the comment already made'],
    'owner-token-file': ['<path>', 'File with the owner token (mode 600); else ORCA_OWNER_TOKEN']
  },
  'bot room members': {
    room: ['<room>', 'Group room id, thread id or group name; also accepted positionally'],
    thread: ['<id>', "One of the group's threads"]
  },
  'bot room read': {
    room: ['<room>', 'Group room id, thread id or group name; also accepted positionally'],
    thread: ['<id>', "One of the group's threads"],
    before: ['<sequence>', 'Lines before this sequence'],
    limit: ['<n>', 'How many lines, newest first (default 40, at most 200)'],
    'owner-token-file': ['<path>', 'File with the owner token (mode 600); else ORCA_OWNER_TOKEN']
  },
  'bot room post': {
    room: ['<room>', 'Group room id, thread id or group name; also accepted positionally'],
    text: ['<text>', 'The post'],
    'text-file': ['<path|->', 'Read the post from a file or stdin'],
    thread: ['<id>', "One of the group's threads"],
    'as-bot': ['<name>', 'Post as this member bot instead of the owner'],
    'request-id': ['<id>', 'A retry with the same id returns the post already made'],
    'owner-token-file': ['<path>', 'File with the owner token (mode 600); else ORCA_OWNER_TOKEN']
  },
  'bot room stop': {
    room: ['<room>', 'Group room id, thread id or group name; also accepted positionally'],
    thread: ['<id>', "One of the group's threads"],
    bot: ['<name>', 'Stop this member only'],
    'owner-token-file': ['<path>', 'File with the owner token (mode 600); else ORCA_OWNER_TOKEN']
  },
  'bot room color': {
    room: ['<room>', 'Group room id, thread id or group name; also accepted positionally'],
    color: ['<color>', 'Its sidebar row color: a palette name, #hex or none'],
    'owner-token-file': ['<path>', 'File with the owner token (mode 600); else ORCA_OWNER_TOKEN']
  },
  digest: {
    since: ['<when>', 'How far back (90m, 12h, 2d, 1w) or a date and time; at most 90 days']
  },
  'card route': {
    key: ['<KEY>', 'Linear card, e.g. ABC-12; also accepted positionally'],
    'hand-off': ['', 'Start that bot in a new chat on the card'],
    bot: ['<name>', 'Hand the card to this bot'],
    'label-only': ['', 'Do nothing unless a bot: label decides']
  }
}
