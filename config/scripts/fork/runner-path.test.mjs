// BAD-1981: the runner PATH the release preflight and the dev builds give their checks.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  RUNNER_MISSING_TOOLS,
  SYSTEM_PATH,
  packageManagerPnpm,
  pnpmScript,
  runnerPath,
  withMissingToolShims,
  writeRunnerShims
} from './runner-path.mjs'

const dirs = []
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'runner-path-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('runner path', () => {
  it('stubs the tools the hosted runners lack, so a call fails as an unknown command', () => {
    const shims = writeRunnerShims(join(tempDir(), 'shims'))
    expect(RUNNER_MISSING_TOOLS).toEqual(expect.arrayContaining(['rg', 'fd']))
    expect(statSync(join(shims, 'rg')).mode & 0o111).not.toBe(0)
    const run = spawnSync('/bin/sh', ['-c', 'rg --version'], {
      encoding: 'utf8',
      env: { PATH: withMissingToolShims('/usr/bin:/bin', shims) }
    })
    expect(run.status).toBe(127)
    expect(run.stderr).toContain("rg: not installed on GitHub's hosted runners")
  })

  it('writes a pnpm of the packageManager version that runs through npx', () => {
    const shims = writeRunnerShims(join(tempDir(), 'shims'), {
      tools: [],
      pnpm: { npx: '/opt/node/bin/npx', version: '12.18.0' }
    })
    expect(readFileSync(join(shims, 'pnpm'), 'utf8')).toBe(
      '#!/bin/sh\nexec "/opt/node/bin/npx" --yes "pnpm@12.18.0" "$@"\n'
    )
    expect(() => pnpmScript('/x/npx', '12; rm -rf /')).toThrow(/pnpm version/)
    expect(packageManagerPnpm({ packageManager: 'pnpm@12.18.0+sha512.abc' })).toBe('12.18.0')
    expect(() => packageManagerPnpm({})).toThrow(/packageManager/)
  })

  it('keeps only the stubs, tool folders that exist, Node, cargo and the system folders', () => {
    const root = tempDir()
    const tools = join(root, 'tools')
    const cargo = join(root, 'cargo')
    mkdirSync(tools)
    mkdirSync(cargo)
    const path = runnerPath({
      shimDir: '/s',
      nodeDir: '/usr/bin',
      toolDirs: [tools, join(root, 'gone')],
      cargoDir: cargo
    })
    expect(path.split(':')).toEqual([
      '/s',
      tools,
      '/usr/bin',
      cargo,
      ...SYSTEM_PATH.filter((d) => d !== '/usr/bin')
    ])
    expect(
      runnerPath({ shimDir: '/s', nodeDir: '/n', cargoDir: join(root, 'none') }).split(':')
    ).toEqual(['/s', '/n', ...SYSTEM_PATH])
  })
})
