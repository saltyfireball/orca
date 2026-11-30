// BAD-1231: the fork's guard tests that live outside the fork folders run in fork-sync's
// "Fork tests" step. The Antigravity internal-API guard (BAD-836) sat in src/main/antigravity,
// which the step did not name, so it broke on an upstream merge and the sync stayed green.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..', '..', '..')
const GUARDS = ['src/main/antigravity/antigravity-own-client-identity.test.ts']

// The path filters of the step's `pnpm test` line; vitest keeps a file whose path contains one.
function forkTestFilters() {
  const workflow = readFileSync(path.join(root, '.github/workflows/fork-sync.yml'), 'utf8')
  const step = workflow.slice(workflow.indexOf('- name: Fork tests'))
  const line = step.match(/^\s*run: pnpm test (.+)$/m)
  if (!line) {
    throw new Error('fork-sync.yml has no Fork tests step running pnpm test')
  }
  return line[1].split(/\s+/).filter((arg) => arg && !arg.startsWith('-'))
}

describe('fork-sync Fork tests step', () => {
  it.each(GUARDS)('runs %s', (file) => {
    expect(existsSync(path.join(root, file))).toBe(true)
    expect(forkTestFilters().some((filter) => file.includes(filter))).toBe(true)
  })
})
