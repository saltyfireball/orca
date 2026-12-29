// BAD-1315: on a server, `worker-cleanup --bot` takes a paired computer's bot, read through the real
// bots.roster method `orca bot list` reads; only the cleanup run itself is caught here.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { clientAskPullStarted } from '../../runtime/orchestration/federation/client-asks/client-ask-listeners'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { BOT_METHODS } from '../../runtime/rpc/methods/bots'
import type { BotRosterEntry } from '../../../shared/bot-roster'
import { FORK_WORKER_CLEANUP_HANDLERS } from '../../../cli/fork/worker-cleanup-handlers'

afterEach(() => vi.restoreAllMocks())

function serverWith(
  ownBots: BotRosterEntry[],
  clientBots: { id: string; name: string }[] = [{ id: 'bot_docs', name: 'Docs' }]
) {
  const runtime = new OrcaRuntimeService(null)
  vi.spyOn(runtime.parts.bots.records, 'roster').mockResolvedValue(ownBots)
  vi.spyOn(runtime.parts.orchestration, 'listOrchestrationWorkerServers').mockResolvedValue([])
  clientAskPullStarted(
    runtime,
    { deviceId: 'device_a', fingerprint: 'fp_a' },
    {
      session: 's',
      installationId: 'install_a',
      name: 'Desk Mac',
      bots: clientBots
    }
  )
  const dispatcher = new RpcDispatcher({ runtime, methods: BOT_METHODS })
  const runs: unknown[] = []
  const call = async (method: string, params?: unknown) => {
    if (method === 'fork.workerCleanup.run') {
      runs.push(params)
      return { result: { dryRun: true, enabled: true, rows: [], servers: [] } }
    }
    const response = await dispatcher.dispatch(
      { id: 'cli', authToken: 'local', method, params },
      { caller: { kind: 'desktop' } }
    )
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return { result: response.result }
  }
  return { client: { call }, runs }
}

function run(client: { call: unknown }, bot: string) {
  return FORK_WORKER_CLEANUP_HANDLERS['orchestration worker-cleanup']({
    flags: new Map<string, string | boolean>([
      ['bot', bot],
      ['dry-run', true]
    ]),
    json: false,
    client
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
  } as never)
}

describe('worker-cleanup --bot on a server', () => {
  it("cleans up a paired computer's bot by name in any case or by id, sending its name", async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    for (const bot of ['docs', 'bot_docs']) {
      const { client, runs } = serverWith([])
      await run(client, bot)
      expect(runs).toEqual([{ bot: 'Docs', dryRun: true, includeRemote: false }])
    }
  })

  it('keeps the selector for its own bot, and fails naming every bot for an unknown one', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const own: BotRosterEntry = {
      id: 'bot_ops',
      name: 'Ops',
      agent: 'claude',
      paused: false,
      specialty: null,
      linked: []
    }
    const { client, runs } = serverWith([own])
    await run(client, 'bot_ops')
    expect(runs).toEqual([{ bot: 'bot_ops', dryRun: true, includeRemote: false }])
    await expect(run(client, 'Old Name')).rejects.toThrow(
      'No bot named "Old Name". Bots: Ops, Docs'
    )
    expect(runs).toHaveLength(1)
  })

  it('says a connected paired computer listed none of its bots, and why', async () => {
    const { client, runs } = serverWith([], [])
    const failure = run(client, 'Docs')
    await expect(failure).rejects.toThrow(
      'No bot named "Docs". Bots: (none). "Desk Mac" (paired computer) is connected and lists none of its bots here.'
    )
    await expect(failure).rejects.toThrow("the bot's Who can ask > Paired servers")
    expect(runs).toHaveLength(0)
  })
})
