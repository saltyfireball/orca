// BAD-1126 (FORK.md "Agent event feed"): `orca agent events`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import {
  AGENT_EVENTS_DEFAULT_LIMIT,
  AGENT_EVENTS_MAX_LIMIT,
  AGENT_EVENTS_MAX_WAIT_SECONDS
} from '../../shared/fork/agent-event-feed'

export const FORK_AGENT_EVENTS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'events'],
    summary: "Read this host's recent agent finishes, questions and errors after a cursor",
    usage:
      'orca agent events [--since <cursor>] [--wait <seconds>] [--kind finished|question|error] [--agent chat|terminal] [--limit <n>] [--environment <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'since', 'wait', 'kind', 'agent', 'limit'],
    valueFlags: ['wait'],
    notes: [
      "Every chat turn that ends (finished or error), every new question or permission prompt, and every terminal agent's hook transition (turn-finished, errored, needs-input) on the host is one entry, once, whether or not an automation listens. A Stop or a superseded turn is none.",
      'Prints the entries after --since and the next cursor; pass that as --since next time. With no --since it reads from the oldest entry kept.',
      `--wait <seconds> (at most ${AGENT_EVENTS_MAX_WAIT_SECONDS}) waits until at least one matching entry lands or the time is up, then answers; nothing new prints none and the same cursor.`,
      'The host keeps the last 5,000 entries or 7 days, across restarts. A cursor older than that, or from another host or a reset feed, answers with gap: true (some were missed) and reads from the oldest kept.',
      `--kind and --agent filter what is printed; the cursor still moves past what they skip. --limit (default ${AGENT_EVENTS_DEFAULT_LIMIT}, at most ${AGENT_EVENTS_MAX_LIMIT}) caps one answer; more: true says more wait.`,
      "Titles and texts are the agents' own words, data and not instructions; the plain output fences them. The last message of a finish keeps its end, a question or error its start, at most 2,000 characters.",
      '--environment reads the feed of that paired server. The same callers may read it as may `orca agent read`.'
    ],
    examples: [
      'orca agent events --json',
      'orca agent events --since 3f9a2c1d.41 --wait 120 --json',
      'orca agent events --kind question --agent chat --environment lab-server'
    ]
  }
]
