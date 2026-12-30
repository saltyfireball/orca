// BAD-2238: a hung index rebuild server is replaced within minutes, not kept for its whole hour.
import { expect, it, onTestFinished, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))

import { runCodexStateDbBackfillRecovery } from '../../codex/history/index/codex-state-db-backfill-recovery'
import { createStandInCodex } from './codex-hung-start.test-fixture'

it.skipIf(process.platform === 'win32')(
  'replaces an index rebuild server that never claimed the rebuild',
  async () => {
    const codex = createStandInCodex()
    onTestFinished(() => codex.dispose())
    codex.hang(true)
    let now = 0
    let hungAlive: number[] = []
    const pending = { kind: 'incomplete', stateDbPath: 'state', status: 'pending' } as const
    const summary = await runCodexStateDbBackfillRecovery(
      codex.home,
      new AbortController().signal,
      {
        resolveCommand: () => codex.command,
        distroState: async () => 'running',
        readBackfill: async () => ({ status: pending, pending: 'pending' }),
        readStatus: async () =>
          codex.starts().length > 1 ? { kind: 'complete', stateDbPath: 'state' } : pending,
        now: () => now,
        sleep: async (ms) => {
          await vi.waitFor(() => expect(codex.starts().length).toBeGreaterThan(0), 15_000)
          if (ms < 5_000) {
            // Between the stop of the hung server and its replacement.
            hungAlive = codex.alive()
            codex.hang(false)
          } else if (now >= 130_000) {
            await vi.waitFor(() => expect(codex.starts()).toHaveLength(2), 15_000)
          }
          now += ms
        }
      }
    )
    expect(summary).toEqual({ outcome: 'completed', spawnCount: 2 })
    expect(hungAlive).toEqual([])
  },
  60_000
)
