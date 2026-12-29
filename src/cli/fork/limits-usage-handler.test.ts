import { describe, expect, it } from 'vitest'
import { BUNDLED_SKILL_GUIDES } from '../skills/bundled-skill-guides'
import { formatPooledLimits } from './limits-usage-handler'
import { FORK_LIMITS_COMMAND_SPECS } from './limits-specs'

const NOW = 1_000_000

describe('formatPooledLimits', () => {
  it('prints each provider window, its accounts and the machines', () => {
    const text = formatPooledLimits({
      now: NOW,
      providers: [
        {
          provider: 'claude',
          accounts: [
            {
              provider: 'claude',
              label: 'work',
              plan: null,
              session: { usedPercent: 80, resetsAt: NOW + 3_600_000 },
              weekly: null,
              updatedAt: NOW,
              machines: ['this machine', 'alpha']
            }
          ],
          windows: [
            {
              kind: 'session',
              usedPercent: 80,
              accounts: 1,
              nextResetAt: NOW + 3_600_000,
              freesPercent: 80
            }
          ]
        }
      ],
      machines: [
        { key: 'local', name: 'this machine', status: 'ok', accounts: 1 },
        { key: 'runtime:alpha', name: 'alpha', status: 'unreachable', accounts: 0 }
      ]
    })
    expect(text).toBe(
      [
        'Claude  1 account',
        '  5-hour  80% used   next reset in 1h frees 80%',
        '    work  5h 80%  wk -  on this machine, alpha',
        'Machines: this machine (1), alpha (not answering)'
      ].join('\n')
    )
  })

  it('says when pooled limits are off', () => {
    expect(formatPooledLimits({ now: NOW, off: true, providers: [], machines: [] })).toContain(
      'off'
    )
  })
})

it('a coordinator is told of the command as it is, and of what it says when off (BAD-2171)', () => {
  const guide = BUNDLED_SKILL_GUIDES.find(({ name }) => name === 'orchestration')?.markdown ?? ''
  const told = guide.split('\n- ').find((line) => line.includes('ORCA limits usage')) ?? ''
  const spec = FORK_LIMITS_COMMAND_SPECS.find(({ path }) => path.join(' ') === 'limits usage')
  expect(told).toContain('--refresh')
  expect(spec?.allowedFlags).toContain('refresh')
  const off = 'pooled limits are off'
  expect(told).toContain(off)
  expect(
    formatPooledLimits({ now: NOW, off: true, providers: [], machines: [] }).toLowerCase()
  ).toContain(off)
})
