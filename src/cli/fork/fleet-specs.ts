// Fleet view (BAD-1503, FORK.md): `orca fleet owners|now|waiting|answer`, across this computer and
// every paired server that runs a bot.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

const HOSTS_NOTE =
  'Reads this computer and every paired server that runs a bot, each on its own host; a server that does not answer is named, and its bots are left out.'

export const FORK_FLEET_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['fleet', 'owners'],
    summary:
      'Who owns what: each bot with its purpose, Linear projects and repos, and who takes a card',
    usage: 'orca fleet owners [<what>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'what'],
    positionalArgs: ['what'],
    notes: [
      'Projects are the owner\'s card map (forkCardRoutes, the one `orca card route` reads); repos are the ones a bot\'s purpose says it owns ("Owns the site and docs repos."), on its own host; linked lists the repos it only loads skills from or its SOUL.md otherwise names, and never answers who owns a repo.',
      '<what> names the bot for one thing: a card key is routed as `orca card route <KEY>` routes it (nothing is handed off); a Linear project or team, a repo or a bot name is looked up in the map; anything else is the default bot.',
      HOSTS_NOTE
    ],
    examples: [
      'orca fleet owners',
      'orca fleet owners docs-site',
      'orca fleet owners ABC-12 --json'
    ]
  },
  {
    path: ['fleet', 'now'],
    summary:
      'What every bot is doing now: its open items, live workers and open chats, and its last ask and answer',
    usage: 'orca fleet now [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      'Items are open ones with what each waits on; workers are live ones with their machine, state, age, card and PR; chats are the 5 most recently active that take mail, with the agent state `orca worktree ps` reads.',
      'Each row ends with its link: dispatch:<id> opens a worker, chat:<id> a chat, orca://bot/<id>?botItem=<n> an item.',
      HOSTS_NOTE
    ],
    examples: ['orca fleet now', 'orca fleet now --bot Writer --json']
  },
  {
    path: ['fleet', 'waiting'],
    summary: 'Everything waiting on the owner, across every bot and paired server, in one list',
    usage: 'orca fleet waiting [--days <n>] [--include-ended] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'days', 'include-ended'],
    booleanFlags: ['include-ended'],
    notes: [
      "Needs you items with their asks and options; worker questions and escalations to a Run that no reply answered and that no live agent coordinates (a person's own Run, or one whose coordinator chat is gone); and questions one bot sent another for the owner that no reply answered.",
      "A worker question to a live bot or agent coordinator is that agent's to answer and is left out, as is any ask whose worker's task already finished. --days looks back that far (7 by default, at most 90).",
      'A Run whose coordinator chat is gone has ended: its asks are counted per host, not listed; --include-ended lists them. Asks from ended Runs older than 7 days are left out either way.',
      '--json adds totals: how many items, questions, requests and ended asks, in all and per host.',
      "Each ask says whether it is a hard gate (secrets, sign-ins, money, deletes, force pushes, sending to other people), which only the owner's own words answer.",
      HOSTS_NOTE
    ],
    examples: [
      'orca fleet waiting',
      'orca fleet waiting --days 2 --json',
      'orca fleet waiting --include-ended'
    ]
  },
  {
    path: ['fleet', 'defaults'],
    summary:
      'The asks on this computer that went ahead with their recommended answers because nobody answered',
    usage: 'orca fleet defaults [--days <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'days'],
    notes: [
      'An ask goes ahead only with going ahead turned on (`orca settings set forkItemGoAhead true`, by a person; forkItemGoAheadMinutes is the default wait), when every question in it was marked --reversible with a --recommended answer and a local, reversible --step (local-edit, wording or approach), its words touch no hard gate, and the owner did nothing on the item since it asked. Tool approvals and orchestration gates never go ahead.',
      'Each row is the item, the answer taken, when and after how long, and whether the owner answered again since. To undo one, answer its question again: the agent is told that answer replaces the default one.',
      '--days looks back that far (30 by default, at most 365). This computer only.'
    ],
    examples: ['orca fleet defaults', 'orca fleet defaults --days 2 --json']
  },
  {
    path: ['fleet', 'answer'],
    summary:
      "Answer an ask `orca fleet waiting` lists with the owner's words, marked as relayed by a bot",
    usage:
      "orca fleet answer (--item <n> --bot <name> [--question <eN>] | --message <id> [--on <server>]) --text <owner's words> --relayed-by <bot> [--owner-message <id> [--owner-chat <id>]] [--owner-quote] [--owner-token-file <path>] [--request-id <id>] [--json]",
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'item',
      'bot',
      'question',
      'message',
      'on',
      'text',
      'text-file',
      'relayed-by',
      'owner-quote',
      'owner-message',
      'owner-chat',
      'owner-token-file',
      'request-id'
    ],
    booleanFlags: ['owner-quote'],
    notes: [
      "An item is answered as the owner's comment, by owner token (--owner-token-file, as `orca bot item answer`, whose help says how to keep the token), on the host that runs its bot; it ends with \"Relayed from the owner by <bot>\". A message gets a reply on its host with the same line; only its Run's coordinator may answer a worker's question, and Orca prints the refusal for anyone else.",
      "A hard gate (secrets, sign-ins, money, deletes, force pushes, sending to other people) takes only the owner's own words: --owner-message <id> names the owner's message in your own chat (the row id, the `id` of its entry in orca chat history --json, where the owner's own messages read by: owner; the chat is the one this command runs in, or --owner-chat), which the host reads: it must be one the owner typed in the app or on a phone they marked, newer than the ask, with the --text words in it. It is then posted as a quote that names the message. --owner-quote alone passes nothing. Without such a message, leave it for the owner to answer in the app or on the phone.",
      "The gate reads the ask (an item from the item itself on its host, a message from the message) and the answer's words. The quote is read on the host that answers, so the owner's message must be in a chat on that computer."
    ],
    examples: [
      "orca fleet answer --item 12 --bot Writer --text 'Ship it Friday' --relayed-by Concierge --owner-token-file ~/.config/orca-mcp/owner-token",
      "orca fleet answer --message msg_0a1b2c --text 'Use the second option' --relayed-by Concierge"
    ]
  }
]
