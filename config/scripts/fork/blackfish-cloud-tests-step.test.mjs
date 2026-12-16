// BAD-1890: fork-sync installs the cloud workspace and runs the Blackfish Cloud Workers' tests
// before Fork tests, which start the share Worker through wrangler dev.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const workflow = readFileSync(
  path.resolve(import.meta.dirname, '../../../.github/workflows/fork-sync.yml'),
  'utf8'
)

describe('fork-sync Blackfish cloud tests', () => {
  it('installs cloud/ and runs every blackfish Worker test before Fork tests', () => {
    const install = workflow.indexOf('- name: Install cloud dependencies')
    const tests = workflow.indexOf('- name: Blackfish cloud tests')
    const forkTests = workflow.indexOf('- name: Fork tests')
    expect(install).toBeGreaterThan(-1)
    expect(tests).toBeGreaterThan(install)
    expect(forkTests).toBeGreaterThan(tests)
    const step = workflow.slice(tests, forkTests)
    expect(step).toContain('working-directory: cloud')
    expect(step).toContain('pnpm -r --filter "./apps/blackfish-*" run test')
    expect(workflow.slice(install, tests)).toContain('pnpm install --frozen-lockfile')
  })
})
