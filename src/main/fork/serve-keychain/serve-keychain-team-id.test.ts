import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  appBundlePathFor,
  probeServeKeychainGrant,
  serveKeychainAllowed
} from './serve-keychain-team-id'
import { withholdUnreachableKeychainForServe } from '../../host/serve-keychain-guard'
import { safeStorageWithheldReason } from '../../host/safe-storage-availability'

const run = (stderr: string, code = 0) =>
  (async () => ({ code, stderr, stdout: '', timedOut: false })) as never

describe('serve keychain grant (BAD-949)', () => {
  it('finds the bundle behind the executable', () => {
    expect(appBundlePathFor('/Applications/Demo.app/Contents/MacOS/Demo')).toBe(
      '/Applications/Demo.app'
    )
    expect(appBundlePathFor('/usr/bin/node')).toBeNull()
  })

  it('calls a team id stable and no team id per build', async () => {
    const execPath = '/Applications/Demo.app/Contents/MacOS/Demo'
    expect(
      await probeServeKeychainGrant({
        execPath,
        run: run('TeamIdentifier=ABCDE12345\n')
      })
    ).toEqual({
      kind: 'stable'
    })
    const perBuild = await probeServeKeychainGrant({
      execPath,
      run: run('TeamIdentifier=not set\n')
    })
    expect(perBuild.kind).toBe('per-build')
    expect(await probeServeKeychainGrant({ execPath, run: run('boom', 1) })).toEqual({
      kind: 'unknown'
    })
  })

  it('reads ORCA_SERVE_KEYCHAIN=allow', () => {
    expect(serveKeychainAllowed({ ORCA_SERVE_KEYCHAIN: ' Allow ' })).toBe(true)
    expect(serveKeychainAllowed({})).toBe(false)
  })

  it('withholds the keychain for a per-build grant before any probe or read', async () => {
    const warn: string[] = []
    let reachabilityProbed = false
    await withholdUnreachableKeychainForServe({
      platform: 'darwin',
      grant: async () => ({ kind: 'per-build', reason: 'per build' }),
      probe: async () => {
        reachabilityProbed = true
        return { kind: 'reachable' }
      },
      warn: (m) => warn.push(m),
      allowed: false
    })
    expect(safeStorageWithheldReason()).toBe('per build')
    expect(reachabilityProbed).toBe(false)
    expect(warn[0]).toContain('ORCA_SERVE_KEYCHAIN=allow')
  })

  it.skipIf(process.platform !== 'darwin')(
    'reads the real signature of a real signed bundle (ad hoc: no team id)',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'serve-keychain-'))
      try {
        const macos = join(dir, 'Demo.app', 'Contents', 'MacOS')
        mkdirSync(macos, { recursive: true })
        writeFileSync(
          join(dir, 'Demo.app', 'Contents', 'Info.plist'),
          '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Demo</string><key>CFBundleIdentifier</key><string>test.demo</string></dict></plist>'
        )
        // A script, not a copy of a system binary: it is signed and read, never launched.
        writeFileSync(join(macos, 'Demo'), '#!/bin/sh\nexit 0\n')
        chmodSync(join(macos, 'Demo'), 0o755)
        execFileSync('/usr/bin/codesign', ['-s', '-', '--force', join(dir, 'Demo.app')])
        const grant = await probeServeKeychainGrant({
          execPath: join(macos, 'Demo')
        })
        expect(grant.kind).toBe('per-build')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
})
