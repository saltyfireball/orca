import { describe, expect, it } from 'vitest'
import { newTabAgentOptionsFrom } from './mobile-new-tab-agent-loader'

// Fork (FORK.md "Custom ACP agents"): custom-acp is a TuiAgent but never auto-picked or detected.
describe('newTabAgentOptionsFrom with a custom ACP default', () => {
  it('ignores a saved custom-acp default and keeps the auto-pick order', () => {
    const options = newTabAgentOptionsFrom({ defaultTuiAgent: 'custom-acp' }, [
      'codex',
      'claude',
      'custom-acp'
    ])
    expect(options.map((option) => option.agent)).toEqual(['claude', 'codex'])
  })

  it('still puts a detected built-in default first', () => {
    const options = newTabAgentOptionsFrom({ defaultTuiAgent: 'codex' }, ['claude', 'codex'])
    expect(options.map((option) => option.agent)).toEqual(['codex', 'claude'])
  })
})
