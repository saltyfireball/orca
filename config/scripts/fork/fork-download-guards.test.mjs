// BAD-1736: the orcad-template-fork job's security and registry downloads run only when hashFiles
// finds upstream's build script; a moved script skipped them with no word. The guard check fails
// the lane first, naming the step and the paths its guard looks for.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import {
  REPO_ROOT,
  WORKFLOW,
  deadGuards,
  downloadGuards,
  hashFilesPaths,
  main
} from './fork-download-guards.mjs'

const workflowText = () => readFileSync(path.join(REPO_ROOT, WORKFLOW), 'utf8')

const made = []
afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

/** A checkout with this repo's fork-sync.yml and only the given files. */
function checkout(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'fork-guards-'))
  made.push(root)
  for (const [file, text] of Object.entries({ [WORKFLOW]: workflowText(), ...files })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  return root
}

function run(root) {
  const out = []
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => (out.push(String(chunk)), true))
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => (out.push(String(chunk)), true))
  return { code: main('orcad-template-fork', root), out: out.join('') }
}

describe('fork download guards', () => {
  it('reads each path a hashFiles guard names', () => {
    expect(hashFilesPaths("hashFiles('a/b.mjs', \"c.mjs\") != ''")).toEqual(['a/b.mjs', 'c.mjs'])
    expect(hashFilesPaths('inputs.release')).toEqual([])
  })

  it('finds the security and registry downloads in the fork template job', () => {
    const guards = downloadGuards(workflowText())
    expect(guards.map(({ step }) => step)).toEqual([
      'Collect the Windows security addons',
      'Collect the Windows registry addons'
    ])
    expect(guards[1].paths).toEqual([
      'config/scripts/native-build/windows/build-windows-registry-addon.mjs'
    ])
    expect(deadGuards(guards, () => true)).toEqual([])
  })

  it('passes on this checkout', () => {
    expect(run(REPO_ROOT).code).toBe(0)
  })

  it('fails, naming the step and its paths, when upstream moved the build script', () => {
    const guards = downloadGuards(workflowText())
    const security = Object.fromEntries(guards[0].paths.map((file) => [file, '// build\n']))
    const { code, out } = run(
      checkout({
        ...security,
        'config/scripts/native-build/windows/build-registry-addon-renamed.mjs': '// build\n'
      })
    )
    expect(code).toBe(1)
    expect(out).toContain(
      '::error::orcad-template-fork: "Collect the Windows registry addons" would be skipped: none of config/scripts/native-build/windows/build-windows-registry-addon.mjs exists.'
    )
    expect(out).not.toContain('Collect the Windows security addons')
  })

  it('runs in the fork template job before any download', () => {
    const steps = parse(workflowText()).jobs['orcad-template-fork'].steps
    const check = steps.findIndex(
      (step) => step.run === 'node config/scripts/fork/fork-download-guards.mjs orcad-template-fork'
    )
    const firstDownload = steps.findIndex((step) =>
      String(step.uses ?? '').startsWith('actions/download-artifact@')
    )
    const install = steps.findIndex(
      (step) => step.uses === './.github/actions/install-node-dependencies'
    )
    expect(check).toBeGreaterThan(install)
    expect(check).toBeLessThan(firstDownload)
  })
})
