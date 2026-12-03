// BAD-1112: `orca automations create --bot` takes an agent.* or automation.* rule for a bot with no
// connectors (both happen on this host), and still refuses a Slack rule, naming Slack.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { AUTOMATION_HANDLERS } from './automations'
import { RuntimeClient } from '../runtime/client'
import { AUTOMATION_COMMAND_SPECS } from '../specs/automations'
import { AutomationCreate } from '../../shared/rpc-contract/automations/automation-params'

afterEach(() => {
  vi.restoreAllMocks()
})

const parseFlags = (argv: string[]) => {
  const paths = AUTOMATION_COMMAND_SPECS.map((spec) => spec.path)
  const parsed = parseArgs(argv, paths, AUTOMATION_COMMAND_SPECS)
  return normalizeCommandPositionals(AUTOMATION_COMMAND_SPECS, parsed).flags
}

const reply = (result: unknown) => ({
  id: 'request',
  ok: true as const,
  result,
  _meta: { runtimeId: 'host' }
})

/** Runs `automations create` for a bot with no connectors; the automation.create params it sent. */
async function create(on: string, ...extra: string[]): Promise<unknown[]> {
  const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
  const created: unknown[] = []
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    if (method === 'bots.list') {
      return reply({
        bots: [{ id: 'bot-1', name: 'Marlin', agent: 'claude' }],
        threadReplies: true
      })
    }
    if (method === 'automation.create') {
      created.push(AutomationCreate.parse(JSON.parse(JSON.stringify(params))))
      return reply({ automation: { id: 'automation-1' } })
    }
    throw new Error(`Unexpected RPC ${method}`)
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  await AUTOMATION_HANDLERS['automations create']({
    flags: parseFlags([
      'automations',
      'create',
      '--bot',
      'Marlin',
      '--name',
      'Watch chats',
      '--on',
      on,
      '--prompt',
      'NO_REPLY',
      ...extra
    ]),
    client,
    cwd: '/unused',
    json: true
  })
  return created
}

describe('automations create --bot with a rule from this host', () => {
  it.each<[string, string[], object]>([
    ['agent.finished kind=chat', [], { source: 'agent', event: 'finished', kind: 'chat' }],
    ['agent.finished kind=chat', ['--once'], { source: 'agent', event: 'finished', kind: 'chat' }],
    ['automation.run_failed', [], { source: 'automation', event: 'run_failed' }]
  ])('saves %s %j for a bot with no connectors', async (on, extra, rule) => {
    const created = await create(on, ...extra)
    expect(created).toEqual([expect.objectContaining({ on: [expect.objectContaining(rule)] })])
  })

  it('refuses slack.mentioned without Slack, naming Slack and the event', async () => {
    await expect(create('slack.mentioned')).rejects.toThrow(
      'Marlin has no Slack connector, so slack.mentioned would never start it.'
    )
  })
})
