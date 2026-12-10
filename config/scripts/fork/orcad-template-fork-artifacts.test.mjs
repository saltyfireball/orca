// BAD-1711: fork-sync's orcad-template-fork job packages the template the way upstream's assembly
// job in node-server-tests.yml does, from the same named artifacts the qualification lanes upload.
// Upstream v1.4.304 made build-orcad.mjs require the Windows registry addon for win32 targets and
// added an orcad-windows-registry download to its assembly; the fork job lacked it, so the release
// failed at `pnpm build:orcad-template`. Every named artifact upstream's assembly collects (but the
// standalone Bun ones, which the fork does not build) must be collected by the fork job too.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const repoRoot = resolve(import.meta.dirname, '../../..')
const workflow = (name) => parse(readFileSync(resolve(repoRoot, '.github/workflows', name), 'utf8'))

const buildsTemplate = (job) =>
  (job.steps ?? []).some((step) => /^pnpm build:orcad-template\s*$/m.test(step.run ?? ''))

const downloads = (job) =>
  (job.steps ?? [])
    .filter((step) => String(step.uses ?? '').startsWith('actions/download-artifact@'))
    .filter((step) => !String(step.if ?? '').includes('inputs.standalone_bun'))
    .map((step) => step.with?.name ?? `pattern:${step.with?.pattern}`)

describe('orcad-template-fork collects what upstream template assembly collects (BAD-1711)', () => {
  const upstream = Object.values(workflow('node-server-tests.yml').jobs).filter(buildsTemplate)
  const fork = workflow('fork-sync.yml').jobs['orcad-template-fork']

  it('finds one upstream assembly job and the fork job, both building the template', () => {
    expect(upstream).toHaveLength(1)
    expect(buildsTemplate(fork)).toBe(true)
  })

  it('downloads every named artifact upstream downloads', () => {
    const forkNames = new Set(downloads(fork))
    const wanted = downloads(upstream[0]).filter((name) => !name.startsWith('pattern:'))
    expect(wanted).toContain('orcad-windows-registry')
    expect(wanted.filter((name) => !forkNames.has(name))).toEqual([])
  })

  it('puts the registry addons where build-orcad.mjs looks for them', () => {
    const step = fork.steps.find((s) => s.with?.name === 'orcad-windows-registry')
    expect(step.with.path).toBe('.build/windows-registry')
  })
})
