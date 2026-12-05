// BAD-1505 (FORK.md "The owner's deputy"): `orca deputy status|log|act`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const FORK_DEPUTY_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['deputy', 'status'],
    summary: "Show which bot is your owner's deputy, and whether this chat is it",
    usage: 'orca deputy status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'The owner names one bot as their deputy in Settings > Blackfish > Deputy, and turns it off there. No command sets it.'
    ],
    examples: ['orca deputy status --json']
  },
  {
    path: ['deputy', 'log'],
    summary: 'List what the deputy did for the owner, newest first',
    usage: 'orca deputy log [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'limit'],
    notes: [
      'Every automation create, edit, run and removal and every bot the deputy made, on this machine and the paired servers it reached through this one.'
    ],
    examples: ['orca deputy log', 'orca deputy log --limit 20 --json']
  },
  {
    path: ['deputy', 'act'],
    summary:
      "As the owner's deputy, manage any automation or create a bot, here or on a paired server",
    usage: 'orca deputy act --action <action> [--params <json>] [--on <server>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'action', 'params', 'on'],
    notes: [
      "Only the deputy bot's own chat may run it; anyone else is refused and nothing changes.",
      "--action is one of automation.list, automation.show, automation.runs, automation.create, automation.update, automation.delete, automation.runNow, bots.create. --params is that method's params as a JSON object.",
      'bots.create takes {"name", "agent"?, "seed": {"purpose", "watches"?, "does"?, "reports"?, "templateId"?}, "handOff"?: [{"id", "name"}]}.',
      '--on names a paired server (as orca environment list shows it); this machine checks the grant and relays the act there.',
      "An automation the deputy saves or edits records it as made by the deputy for the owner. Deleting a bot, secrets, sign-ins, settings, guards and caps stay the owner's own."
    ],
    examples: [
      'orca deputy act --action automation.list --on build-box --json',
      'orca deputy act --action automation.update --params \'{"id":"AUTOMATION_ID","updates":{"enabled":false}}\'',
      'orca deputy act --action bots.create --on build-box --params \'{"name":"Gardener","seed":{"purpose":"Keeps the garden notes tidy."}}\''
    ]
  }
]
