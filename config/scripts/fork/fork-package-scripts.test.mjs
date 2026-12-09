// BAD-1635: an upstream merge rewrites package.json's scripts block and has dropped the fork's own
// entries twice (BAD-837, v1.4.299). This fails the fork test set when one goes missing again.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LINT_STEPS } from '../preflight/changed-checks/run-lint.mjs'

const repoRoot = resolve(import.meta.dirname, '../../..')
const { scripts } = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8'))

const FORK_SCRIPTS = {
  'check:private-names': 'node config/scripts/fork/check-private-names.mjs',
  'check:injected-context-ratchet':
    'node config/scripts/static-analysis/ratchets/source-budget/check-injected-context-ratchet.mjs',
  'generate:fork-settings-catalog': 'node config/scripts/fork/generate-fork-settings-catalog.mjs',
  'notices:generate':
    'node config/scripts/fork/third-party-notices.mjs && node config/scripts/fork/third-party-notices.mjs mobile --production'
}

describe('fork package.json scripts', () => {
  it('keeps every fork script entry, pointing at a file that exists', () => {
    for (const [name, command] of Object.entries(FORK_SCRIPTS)) {
      expect(scripts[name], `package.json script ${name}`).toBe(command)
      for (const file of command.match(/config\/scripts\/\S+\.mjs/g)) {
        expect(existsSync(resolve(repoRoot, file)), file).toBe(true)
      }
    }
  })

  it('has a script for every lint step, so pnpm lint does not throw', () => {
    const missing = LINT_STEPS.filter((name) => name !== 'oxlint' && !scripts[name])
    expect(missing).toEqual([])
  })
})
