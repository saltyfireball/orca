// Option text of `orca fleet` (BAD-1503), and the owner quote it adds to `orca bot item answer`.
import type { ForkFlagHelp, ForkFlagHelpLine } from './fork-flag-help-line'
import { FORK_CHAT_FLAG_HELP } from './fork-flag-help-chats'

const OWNER_QUOTE: ForkFlagHelpLine = [
  '',
  "The text is the owner's own words, unchanged; a hard gate also needs --owner-message"
]
const OWNER_MESSAGE: ForkFlagHelpLine = [
  '<id>',
  "The owner's message the text is quoted from, in your own chat (its id in orca chat history --json): a hard gate needs it"
]
const OWNER_CHAT: ForkFlagHelpLine = [
  '<id>',
  "The chat the owner's message is in (orca_session_id); default the chat this runs in"
]
const OWNER_TOKEN_FILE: ForkFlagHelpLine = [
  '<path>',
  'File with the owner token (mode 600); else ORCA_OWNER_TOKEN'
]

export const FORK_FLEET_FLAG_HELP: ForkFlagHelp = {
  'fleet owners': {
    what: ['<what>', 'A card key, Linear project or team, repo or bot; also accepted positionally']
  },
  'fleet now': {
    bot: ['<name>', 'Only this bot']
  },
  'fleet waiting': {
    days: ['<n>', 'Look back this many days (default 7, at most 90)'],
    'include-ended': [
      '',
      'List the asks from ended Runs (no live coordinator chat) too, from the last 7 days'
    ]
  },
  'fleet defaults': {
    days: ['<n>', 'Look back this many days (default 30, at most 365)']
  },
  'fleet answer': {
    item: ['<n>', 'Item number, as `orca fleet waiting` prints it (with --bot)'],
    bot: ['<name>', 'The bot whose item it is'],
    question: ['<eN>', 'Answer this question only, e.g. e12'],
    message: ['<id>', 'Message id of a question or escalation, as `orca fleet waiting` prints it'],
    on: ['<server>', 'The paired server the message is on, as `orca fleet waiting` names it'],
    text: ['<text>', "The owner's words"],
    'text-file': ['<path|->', 'Read the text from a file or stdin'],
    'relayed-by': ['<bot>', 'The bot relaying the answer; the comment names it'],
    'owner-quote': OWNER_QUOTE,
    'owner-message': OWNER_MESSAGE,
    'owner-chat': OWNER_CHAT,
    'owner-token-file': OWNER_TOKEN_FILE,
    'request-id': ['<id>', 'A retry with the same id returns the comment already made']
  },
  'bot item answer': {
    ...FORK_CHAT_FLAG_HELP['bot item answer'],
    'owner-quote': OWNER_QUOTE,
    'owner-message': OWNER_MESSAGE,
    'owner-chat': OWNER_CHAT
  }
}
