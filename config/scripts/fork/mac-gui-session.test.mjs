// BAD-2043: a Mac build user with no GUI session (the release runners' LaunchDaemon user, BAD-2018)
// skips the compile cache step instead of waiting 60 s for an app ready that never comes, and the
// app built that way still starts with its per-user compile cache.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMainCompileCacheEnableBanner } from '../../build-plugins/main-cjs-entry-shim.ts'

const require = createRequire(import.meta.url)
const { generateNodeCompileCache } = require('../generate-node-compile-cache.cjs')
const { macGuiSessionMissing } = require('./mac-gui-session.cjs')

const dirs = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

// A stand-in for /bin/launchctl: records its arguments and exits with the given status.
function fakeLaunchctl(status) {
  const dir = tempDir('bf-launchctl-')
  const path = join(dir, 'launchctl')
  const argsFile = join(dir, 'args')
  writeFileSync(path, `#!/bin/sh\necho "$@" > '${argsFile}'\nexit ${status}\n`)
  chmodSync(path, 0o755)
  return { path, args: () => readFileSync(argsFile, 'utf8').trim() }
}

function packagedApp() {
  const root = tempDir('bf-cache-app-')
  const resourcesDir = join(root, 'Blackfish.app', 'Contents', 'Resources')
  const staleTag = join(resourcesDir, 'node-compile-cache', 'v24.23.0-arm64-540de6a9')
  mkdirSync(staleTag, { recursive: true })
  writeFileSync(join(staleTag, 'deadbeef'), 'stale')
  return { root, resourcesDir }
}

describe.skipIf(process.platform === 'win32')(
  'compile cache on a Mac build user with no GUI session',
  () => {
    it('skips generation with a log line naming why, and leaves no cache in the app', async () => {
      const launchctl = fakeLaunchctl(125)
      const { root, resourcesDir } = packagedApp()
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})

      // The real hook in generate-node-compile-cache.cjs, as electron-builder's afterPack calls it;
      // no packaged executable exists, so reaching the launch would throw instead.
      const result = await generateNodeCompileCache({
        appOutDir: root,
        resourcesDir,
        platform: 'darwin',
        arch: 'arm64',
        productFilename: 'Blackfish',
        forkGuiSessionProbe: { uid: 4242, launchctlPath: launchctl.path }
      })

      expect(result).toEqual({ skipped: true, reason: 'no-gui-session' })
      expect(launchctl.args()).toBe('print gui/4242')
      expect(existsSync(join(resourcesDir, 'node-compile-cache'))).toBe(false)
      const line = log.mock.calls.map((call) => call.join(' ')).join('\n')
      expect(line).toContain('skipped target darwin/arm64')
      expect(line).toContain('uid 4242) has no GUI session (launchctl print gui/4242 exited 125)')
    })

    it('generates as before when the user has a GUI session or launchctl cannot tell', () => {
      const withSession = fakeLaunchctl(0)
      expect(macGuiSessionMissing({ uid: 501, launchctlPath: withSession.path })).toBeNull()
      expect(withSession.args()).toBe('print gui/501')
      expect(macGuiSessionMissing({ uid: 501, launchctlPath: '/nonexistent/launchctl' })).toBeNull()
      expect(macGuiSessionMissing({ uid: undefined })).toBeNull()
    })

    it('never probes for a Linux target', async () => {
      const launchctl = fakeLaunchctl(125)
      const root = tempDir('bf-cache-linux-')
      await expect(
        generateNodeCompileCache({
          appOutDir: root,
          resourcesDir: join(root, 'resources'),
          platform: 'linux',
          arch: 'riscv64',
          productFilename: 'blackfish',
          forkGuiSessionProbe: { uid: 4242, launchctlPath: launchctl.path }
        })
      ).resolves.toEqual({ skipped: true })
      expect(existsSync(join(launchctl.path, '..', 'args'))).toBe(false)
    })
  }
)

describe('the packaged entry shim on a Mac app built without the cache', () => {
  it('starts and enables the per-user compile cache, with nothing to seed it from', () => {
    const { resourcesDir } = packagedApp()
    rmSync(join(resourcesDir, 'node-compile-cache'), { recursive: true, force: true })
    const home = tempDir('bf-home-')
    const activeDir = join(home, 'active-cache')
    mkdirSync(activeDir)
    const enabled = []
    const mod = {
      constants: { compileCacheStatus: { ENABLED: 1 } },
      enableCompileCache: (options) => {
        enabled.push(options)
        return { status: 1 }
      },
      getCompileCacheDir: () => activeDir
    }
    const fakeRequire = (name) => {
      if (name === 'electron') {
        return { app: { isPackaged: true, getVersion: () => '1.4.317' } }
      }
      if (name === 'node:module') {
        return mod
      }
      if (name === 'node:os') {
        return { homedir: () => home }
      }
      return require(name)
    }
    const fakeProcess = { platform: 'darwin', env: {}, version: process.version, arch: 'arm64' }

    // The banner the build puts at the top of out/main/index.js; its catch hides any throw, so the
    // checks below are what show the shim got as far as the per-user cache.
    runInNewContext(createMainCompileCacheEnableBanner(), {
      require: fakeRequire,
      process: fakeProcess,
      __dirname: join(resourcesDir, 'app.asar', 'out', 'main'),
      Buffer,
      Reflect,
      globalThis: {}
    })

    expect(enabled).toEqual([
      {
        directory: join(
          home,
          'Library',
          'Caches',
          'com.stablyai.orca',
          'node-compile-cache',
          '1.4.317'
        ),
        portable: true
      }
    ])
  })
})
