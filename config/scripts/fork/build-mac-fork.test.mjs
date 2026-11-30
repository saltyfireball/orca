import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  FORK_APP_BUNDLE_ID,
  FORK_COMPUTER_USE_BUNDLE_ID,
  FORK_MENU_BAR_BUNDLE_ID,
  buildMacPhases,
  buildMacPrerequisiteScripts,
  electronBuilderArgs,
  forkPrerequisiteEnv,
  forkPrerequisiteStepArgs
} from './build-mac-fork.mjs'
import { menuBarBundleIdArg } from '../native-build/macos/build-menu-bar-macos.mjs'

const repoRoot = resolve(import.meta.dirname, '../../..')
const read = (path) => readFileSync(resolve(repoRoot, path), 'utf8')

describe('fork build:mac steps', () => {
  it('names the computer-use helper with the fork id for every step', () => {
    const env = forkPrerequisiteEnv({ PATH: '/bin', ORCA_COMPUTER_MACOS_BUNDLE_ID: 'stock' })
    expect(env).toEqual({
      PATH: '/bin',
      ORCA_COMPUTER_MACOS_BUNDLE_ID: FORK_COMPUTER_USE_BUNDLE_ID
    })
    expect(FORK_COMPUTER_USE_BUNDLE_ID).toBe('com.saltyfireball.orca.computer-use')
  })

  it('builds the notification helper for the fork id and leaves other steps as upstream runs them', () => {
    expect(forkPrerequisiteStepArgs('build:notification-status-macos')).toEqual([
      'run',
      'build:notification-status-macos',
      '--bundle-id',
      FORK_APP_BUNDLE_ID
    ])
    expect(forkPrerequisiteStepArgs('build:computer-macos')).toEqual([
      'run',
      'build:computer-macos'
    ])
  })

  it("builds upstream's menu bar helper with the fork's own id", () => {
    const steps = buildMacPrerequisiteScripts(JSON.parse(read('package.json')).scripts['build:mac'])
    expect(steps).toContain('build:menu-bar-macos')
    const [, script, ...scriptArgs] = forkPrerequisiteStepArgs('build:menu-bar-macos')
    expect(script).toBe('build:menu-bar-macos')
    expect(menuBarBundleIdArg(scriptArgs)).toBe('com.saltyfireball.orca.menu-bar')
    expect(FORK_MENU_BAR_BUNDLE_ID).toBe('com.saltyfireball.orca.menu-bar')
    expect(menuBarBundleIdArg([])).toBeUndefined()
  })

  it("covers the helper steps in upstream's build:mac", () => {
    const steps = buildMacPrerequisiteScripts(JSON.parse(read('package.json')).scripts['build:mac'])
    expect(steps).toContain('build:computer-macos')
    expect(steps).toContain('build:notification-status-macos')
  })

  it('runs both halves unless the release workflow asks for one', () => {
    const full = { dmg: true }
    expect(buildMacPhases([])).toEqual({ prerequisites: true, package: true, ...full })
    expect(buildMacPhases(['--prerequisites'])).toEqual({
      prerequisites: true,
      package: false,
      ...full
    })
    expect(buildMacPhases(['--package'])).toEqual({ prerequisites: false, package: true, ...full })
    expect(() => buildMacPhases(['--pack'])).toThrow(/Unknown argument/)
  })

  it('builds the zip only, with no dmg, when a dev build asks', () => {
    expect(buildMacPhases(['--package', '--no-dmg']).dmg).toBe(false)
    const dev = electronBuilderArgs({ dmg: false })
    expect(dev).toContain('zip')
    expect(dev).toContain('--arm64')
    expect(electronBuilderArgs({ dmg: true })).not.toContain('zip')
  })

  it('keeps the web client projection in every build the dev lane runs', () => {
    // The packaged serve reads out/renderer/.orca-web-client-files.json, which this step writes.
    const { scripts } = JSON.parse(read('package.json'))
    const steps = buildMacPrerequisiteScripts(scripts['build:mac'])
    expect(steps).toContain('build:desktop')
    expect(scripts['build:desktop:assets']).toContain('build:web-from-renderer')
    expect(() => buildMacPhases(['--prerequisites', '--skip-web-client'])).toThrow(
      /Unknown argument/
    )
  })

  it("signs with upstream's batched signer", () => {
    const config = createRequire(import.meta.url)('./electron-builder.fork.config.cjs')
    expect(config.mac.sign).toBe(
      resolve(repoRoot, 'config/scripts/desktop-distribution/macos/sign-mac-app.mjs')
    )
    expect(existsSync(config.mac.sign)).toBe(true)
    expect(read('config/scripts/desktop-distribution/macos/sign-mac-app.mjs')).toContain(
      'batchCodesignCalls: true'
    )
  })

  it('agrees on the fork bundle ids everywhere they are written', () => {
    expect(read('config/scripts/fork/electron-builder.fork.config.cjs')).toContain(
      `appId: '${FORK_APP_BUNDLE_ID}'`
    )
    expect(read('src/main/fork/fork-app-identity.ts')).toContain(
      `FORK_APP_BUNDLE_ID = '${FORK_APP_BUNDLE_ID}'`
    )
    const swift = read(
      'native/computer-use-macos/Sources/OrcaComputerUseMacOSCore/fork/ForkTrustedOrcaApplication.swift'
    )
    expect(swift).toContain(`forkAppBundleId = "${FORK_APP_BUNDLE_ID}"`)
    expect(swift).toContain(`forkHelperBundleId = "${FORK_COMPUTER_USE_BUNDLE_ID}"`)
  })
})
