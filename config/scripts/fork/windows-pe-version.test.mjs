// BAD-1947: a fork release's Windows numeric version. Release 1.4.313001 failed both Windows
// builds with "Invalid Windows executable version: 1.4.313001": a PE version is four 16-bit parts.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { windowsRustExecutableFileVersion } from '../native-build/windows/windows-rust-executable-build.mjs'

const require = createRequire(import.meta.url)
const {
  forkWindowsAfterPack,
  forkWindowsPeVersion,
  pinForkWindowsInstallerVersion,
  windowsPeVersion
} = require('./windows-pe-version.cjs')
const { AppInfo } = require('app-builder-lib/out/appInfo')
// The semver electron-updater compares the feed's version with the app's.
const semver = createRequire(require.resolve('electron-updater'))('semver')

const repoRoot = resolve(import.meta.dirname, '../../..')
const RELEASES = ['1.4.312004', '1.4.313001', '1.4.313002', '1.4.314001']

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const parts = (version) => version.split('.').map(Number)
function comparePe(a, b) {
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < 4; i++) {
    if (x[i] !== y[i]) {
      return x[i] - y[i]
    }
  }
  return 0
}

function appInfo(version) {
  return new AppInfo({
    metadata: { name: 'blackfish', productName: 'Blackfish', version },
    config: {}
  })
}

describe('the Rust executables (CLI launcher, agent hook)', () => {
  it('stamp a fork release as M.m.p.N through upstream build code', () => {
    expect(windowsRustExecutableFileVersion('1.4.313001')).toBe('1.4.313.1')
    expect(windowsRustExecutableFileVersion('1.4.313002')).toBe('1.4.313.2')
    expect(windowsRustExecutableFileVersion('1.4.314001')).toBe('1.4.314.1')
    expect(windowsRustExecutableFileVersion('1.4.313999')).toBe('1.4.313.999')
  })

  it('keep upstream versions as upstream stamps them', () => {
    expect(windowsRustExecutableFileVersion('1.4.313')).toBe('1.4.313.0')
    expect(windowsRustExecutableFileVersion('1.4.313-rc.1')).toBe('1.4.313.0')
    expect(forkWindowsPeVersion('1.4.313')).toBeNull()
    expect(() => windowsRustExecutableFileVersion('not-a-version')).toThrow(/Invalid Windows/)
  })

  it('refuse a third part that is no fork version', () => {
    expect(() => windowsRustExecutableFileVersion('1.4.313000')).toThrow(/Invalid Windows/)
    expect(() => windowsRustExecutableFileVersion('1.4.99999001')).toThrow(/Invalid Windows/)
    expect(() => windowsRustExecutableFileVersion('70000.4.313001')).toThrow(/Invalid Windows/)
  })
})

describe('ordering', () => {
  it('orders the Windows versions as the releases, and every part fits 16 bits', () => {
    const pe = RELEASES.map(windowsPeVersion)
    expect(pe).toEqual(['1.4.312.4', '1.4.313.1', '1.4.313.2', '1.4.314.1'])
    for (const version of pe) {
      expect(parts(version).every((part) => part >= 0 && part <= 65534)).toBe(true)
    }
    for (let i = 1; i < RELEASES.length; i++) {
      expect(comparePe(pe[i], pe[i - 1])).toBeGreaterThan(0)
      // The update check reads only the semver version, which the mapping leaves alone.
      expect(semver.gt(RELEASES[i], RELEASES[i - 1])).toBe(true)
    }
  })
})

describe('the NSIS installer', () => {
  it('electron-builder still stamps VIProductVersion from AppInfo.getVersionInWeirdWindowsForm', () => {
    const nsis = readFileSync(
      require.resolve('app-builder-lib/out/targets/nsis/NsisTarget.js'),
      'utf8'
    )
    expect(nsis).toContain('VIProductVersion: appInfo.getVersionInWeirdWindowsForm()')
  })

  it('takes the mapped version for a fork release on a Windows pack, and runs upstream afterPack', async () => {
    const info = appInfo('1.4.313001')
    // What makensis got before: a third part it cuts to 16 bits.
    expect(info.getVersionInWeirdWindowsForm()).toBe('1.4.313001.0')
    const seen = []
    const context = { electronPlatformName: 'win32', packager: { appInfo: info } }
    await forkWindowsAfterPack(async (ctx) => seen.push(ctx))(context)
    expect(seen).toEqual([context])
    expect(info.getVersionInWeirdWindowsForm()).toBe('1.4.313.1')
    expect(info.version).toBe('1.4.313001')
  })

  it('leaves a Mac pack and an upstream version to upstream', async () => {
    const mac = appInfo('1.4.313001')
    await forkWindowsAfterPack(undefined)({
      electronPlatformName: 'darwin',
      packager: { appInfo: mac }
    })
    expect(mac.getVersionInWeirdWindowsForm()).toBe('1.4.313001.0')
    const stock = appInfo('1.4.313')
    expect(pinForkWindowsInstallerVersion(stock)).toBeNull()
    expect(stock.getVersionInWeirdWindowsForm()).toBe('1.4.313.0')
  })

  it('the overlay wraps afterPack for a --win build only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fork-win-pe-'))
    dirs.push(dir)
    const probe = join(dir, 'probe.cjs')
    writeFileSync(
      probe,
      `const c = require(${JSON.stringify(resolve(import.meta.dirname, 'electron-builder.fork.config.cjs'))})
const u = require(${JSON.stringify(resolve(repoRoot, 'config/electron-builder.config.cjs'))})
process.stdout.write(JSON.stringify({ wrapped: typeof c.afterPack === 'function' && c.afterPack !== u.afterPack }))`
    )
    const run = (args) => {
      const result = spawnSync(process.execPath, [probe, ...args], {
        cwd: repoRoot,
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
        encoding: 'utf8'
      })
      expect(result.status, result.stderr).toBe(0)
      return JSON.parse(result.stdout).wrapped
    }
    expect(run(['--win'])).toBe(true)
    expect(run(['--mac'])).toBe(false)
  })
})

describe('the workflow command', () => {
  it('prints the Windows version of a release', () => {
    const script = resolve(import.meta.dirname, 'windows-pe-version.cjs')
    const result = spawnSync(process.execPath, [script, '1.4.313001'], { encoding: 'utf8' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe('1.4.313.1')
  })
})
