// BAD-1381: the headless server bundle carries the same cloud default as the app. Bundles the real
// reader with the server build's own define options and runs it.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const root = path.resolve(import.meta.dirname, '..', '..', '..')
const NAME = 'ORCA_FORK_STABLY_CLOUD_DEFAULT'
const dirs = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function serverBuildDefault(value) {
  if (value === undefined) {
    vi.stubEnv(NAME, '')
  } else {
    vi.stubEnv(NAME, value)
  }
  vi.resetModules()
  const { ORCAD_COMMONJS_MODULE_OPTIONS } =
    await import('../orcad-distribution/server-bundle/orcad-entry-build.mjs')
  const dir = mkdtempSync(path.join(tmpdir(), 'stably-cloud-define-'))
  dirs.push(dir)
  const outfile = path.join(dir, 'reader.cjs')
  await build({
    entryPoints: [path.join(root, 'src/shared/fork/stably-cloud.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    define: { ...ORCAD_COMMONJS_MODULE_OPTIONS.define },
    logLevel: 'error'
  })
  // A child process: this test run's own define of the name must not stand in for the bundle's.
  const runner = path.join(dir, 'run.cjs')
  writeFileSync(
    runner,
    `console.log(String(require(${JSON.stringify(outfile)}).forkStablyCloudBuildDefault()))`
  )
  return execFileSync(process.execPath, [runner], { encoding: 'utf8' }).trim() === 'true'
}

describe('server bundle cloud default', () => {
  it('is on when the build sets the default on', async () => {
    expect(await serverBuildDefault('on')).toBe(true)
  })

  it('is off for a build that sets nothing or anything else', async () => {
    expect(await serverBuildDefault(undefined)).toBe(false)
    expect(await serverBuildDefault('off')).toBe(false)
  })
})
