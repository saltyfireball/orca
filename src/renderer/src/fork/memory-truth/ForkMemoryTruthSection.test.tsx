// @vitest-environment happy-dom
// BAD-1678: the Blackfish memory section shows a teammate's trees as its own row, the same figure the
// total counts, so the rows under the total add up to it.
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import {
  buildForkMemoryStatus,
  formatForkBytes,
  resolveForkMemorySettings,
  type ForkMemoryTruth
} from '../../../../shared/fork/memory-truth'
import { ForkMemoryTruthSection } from './ForkMemoryTruthSection'

const GB = 1024 ** 3
const breakdown = { agent: GB, tools: 0, shells: 0, other: 0 }

const t = ((_key: string, fallback: string, values?: Record<string, unknown>) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_m, name: string) =>
    String(values?.[name] ?? '')
  )) as unknown as Translate

const truth: ForkMemoryTruth = {
  metric: 'footprint',
  grandTotal: 3 * GB,
  app: { total: GB, electron: GB, helpers: 0, terminalHost: 0 },
  workspaces: [
    {
      worktreeId: 'w',
      worktreeName: 'feature',
      repoName: 'demo',
      memory: GB,
      cpu: 0,
      breakdown,
      sessions: []
    }
  ],
  unattributed: [],
  teammates: [
    {
      teammateId: 'usr_mate',
      name: 'Mate',
      memory: GB,
      cpu: 0,
      sessions: [
        {
          kind: 'chat',
          sessionId: 'c9',
          provider: 'claude',
          pid: 900,
          memory: GB,
          cpu: 0,
          processCount: 3,
          orphanCount: 0,
          breakdown
        }
      ]
    }
  ],
  status: buildForkMemoryStatus(null, resolveForkMemorySettings(null))
}

afterEach(() => cleanup())

it('shows a teammate row with the figure the total counts', () => {
  const view = render(<ForkMemoryTruthSection truth={truth} t={t} />)
  const rows = [...view.container.querySelectorAll('summary')].map((row) => row.textContent)
  expect(rows).toEqual([
    `demo / feature (0)${formatForkBytes(GB)}`,
    `Teammate Mate (1)${formatForkBytes(GB)}`
  ])
})

it('shows no teammate row with no teammate', () => {
  const view = render(<ForkMemoryTruthSection truth={{ ...truth, teammates: [] }} t={t} />)
  expect(view.container.textContent).not.toContain('Teammate')
})
