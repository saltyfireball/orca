// BAD-1890: fork-sync installs the cloud workspace before Fork tests (the desktop's share wiring
// test starts the share Worker through wrangler dev) and runs every Blackfish Cloud package's tests,
// the share Worker's included.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const workflow = readFileSync(path.join(ROOT, '.github/workflows/fork-sync.yml'), 'utf8')

describe('fork-sync Blackfish cloud tests', () => {
  it('installs cloud/ before Fork tests and runs the @blackfish-cloud packages, share included', () => {
    const install = workflow.indexOf('- name: Install cloud dependencies')
    const forkTests = workflow.indexOf('- name: Fork tests')
    const cloudTests = workflow.indexOf('- name: Blackfish Cloud tests')
    expect(install).toBeGreaterThan(-1)
    expect(forkTests).toBeGreaterThan(install)
    expect(workflow.slice(install, forkTests)).toContain(
      'pnpm --dir cloud install --frozen-lockfile'
    )
    expect(cloudTests).toBeGreaterThan(-1)
    expect(workflow.slice(cloudTests, cloudTests + 400)).toContain(
      '--filter "@blackfish-cloud/*" test'
    )
    const share = JSON.parse(
      readFileSync(path.join(ROOT, 'cloud/apps/blackfish-share/package.json'), 'utf8')
    )
    expect(share.name).toBe('@blackfish-cloud/share')
    expect(share.scripts.test).toBeTruthy()
  })
})
