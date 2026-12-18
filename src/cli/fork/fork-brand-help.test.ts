// BAD-1950: the CLI's help names the product Blackfish while the command stays `orca`. Upstream's
// printHelp runs over the real command specs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { printHelp } from '../discovery/help'
import { COMMAND_SPECS } from '../specs'
import { setForkBrandEnabled } from '../../shared/fork/brand/fork-brand'

function helpFor(path: string[]): string {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  try {
    printHelp(COMMAND_SPECS, path)
    return log.mock.calls.map((call) => String(call[0])).join('\n')
  } finally {
    log.mockRestore()
  }
}

describe('CLI help names Blackfish (BAD-1950)', () => {
  beforeEach(() => setForkBrandEnabled(true))
  afterEach(() => setForkBrandEnabled(false))

  it('root and command help say Blackfish and keep the orca command', () => {
    const root = helpFor([])
    expect(root).toContain('Usage: orca <command> [options]')
    expect(root).toContain('Launch Blackfish')
    expect(root).not.toMatch(/\bOrca\b/)
    const serve = helpFor(['serve'])
    expect(serve).toMatch(/^orca serve/)
    expect(serve).not.toMatch(/\bOrca\b/)
  })
})
