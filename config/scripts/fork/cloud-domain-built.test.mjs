// BAD-1887: a build made with BLACKFISH_CLOUD_DOMAIN set carries it, and the output check fails a
// build that lost it. Builds the real reader (src/shared/fork/stably-cloud.ts) with the Mac app's
// define path (vite with fork-build-defines.ts, as electron.vite.config.ts folds it in) and the
// server's (esbuild with the orcad bundle's define options), then reads what was built.
import { build as esbuild } from 'esbuild'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build as viteBuild } from 'vite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withForkBuildDefines } from '../../build-plugins/fork-build-defines.ts'
import { checkCloudDomainBuilt, cloudDomainInOutput } from './cloud-domain-built.mjs'
import {
  devCloudDomainEnv,
  devMacBuildEnv,
  devServerBuildEnv,
  requireDevCloudDomainEnv
} from './dev-build.mjs'

const root = path.resolve(import.meta.dirname, '..', '..', '..')
const READER = path.join(root, 'src/shared/fork/stably-cloud.ts')
const CHECK = path.join(import.meta.dirname, 'cloud-domain-built.mjs')
const DOMAIN = 'example.test'
const dirs = []

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'cloud-domain-built-'))
  dirs.push(dir)
  return dir
}

/** The Mac app's main-process path: vite with the defines electron.vite.config.ts uses. */
async function macMainBundle(domain, env = {}) {
  const outDir = tempDir()
  await viteBuild({
    configFile: false,
    logLevel: 'error',
    define: withForkBuildDefines({}, { ...env, BLACKFISH_CLOUD_DOMAIN: domain ?? '' }),
    build: {
      outDir,
      emptyOutDir: true,
      minify: true,
      ssr: READER,
      rolldownOptions: { output: { format: 'cjs', entryFileNames: 'reader.js' } }
    }
  })
  return { dir: outDir, file: path.join(outDir, 'reader.js') }
}

/** The Linux server's path: esbuild with the orcad bundle's define options under this env. */
async function serverBundle(domain, env = {}) {
  vi.stubEnv('BLACKFISH_CLOUD_DOMAIN', domain ?? '')
  vi.stubEnv('ORCA_FORK_STABLY_CLOUD_DEFAULT', env.ORCA_FORK_STABLY_CLOUD_DEFAULT ?? '')
  vi.stubEnv('ORCA_FORK_CLOUD_PROVIDER_DEFAULT', env.ORCA_FORK_CLOUD_PROVIDER_DEFAULT ?? '')
  vi.resetModules()
  const { ORCAD_COMMONJS_MODULE_OPTIONS } =
    await import('../orcad-distribution/server-bundle/orcad-entry-build.mjs')
  const dir = tempDir()
  const file = path.join(dir, 'orcad-server.js')
  await esbuild({
    entryPoints: [READER],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    minify: true,
    outfile: file,
    define: { ...ORCAD_COMMONJS_MODULE_OPTIONS.define },
    logLevel: 'error'
  })
  vi.unstubAllEnvs()
  return { dir, file }
}

/** What the built reader returns, in a child process so this run's own define cannot stand in. */
function builtDomain(file, read = 'blackfishCloudBuildDomain') {
  const runner = path.join(path.dirname(file), 'run.cjs')
  writeFileSync(runner, `console.log(String(require(${JSON.stringify(file)}).${read}()))`)
  return execFileSync(process.execPath, [runner], { encoding: 'utf8' }).trim()
}

const builtProvider = (file) => builtDomain(file, 'forkCloudProviderBuildDefault')
const RELEASE_ENV = { ORCA_FORK_STABLY_CLOUD_DEFAULT: 'on' }

function runCheck(dir, domain) {
  const env = { ...process.env, BLACKFISH_CLOUD_DOMAIN: domain ?? '' }
  return spawnSync(process.execPath, [CHECK, dir], { env, encoding: 'utf8' })
}

describe.each([
  ['Mac app main bundle', macMainBundle],
  ['Linux server bundle', serverBundle]
])('%s', (_name, bundle) => {
  it('carries the domain the build names, and the check says present', async () => {
    const built = await bundle(DOMAIN)
    expect(builtDomain(built.file)).toBe(DOMAIN)
    expect(cloudDomainInOutput(built.dir, DOMAIN).present).toBe(true)
    const checked = runCheck(built.dir, DOMAIN)
    expect(checked.status).toBe(0)
    expect(checked.stdout).toContain('Blackfish domain present')
    expect(checked.stdout + checked.stderr).not.toContain(DOMAIN)
  }, 60_000)

  it('fails the check when the variable was set but the build lost it', async () => {
    const built = await bundle(undefined)
    expect(builtDomain(built.file)).toBe('null')
    const checked = runCheck(built.dir, DOMAIN)
    expect(checked.status).toBe(1)
    expect(checked.stdout).toContain('Blackfish domain missing from 1 of 1 bundles')
    expect(checked.stdout + checked.stderr).not.toContain(DOMAIN)
  }, 60_000)

  // BAD-1956: a build with the domain starts new installs on Blackfish Cloud; without it, as before.
  it('defaults the provider to blackfish only when the build carries the domain', async () => {
    expect(builtProvider((await bundle(DOMAIN, RELEASE_ENV)).file)).toBe('blackfish')
    expect(builtProvider((await bundle(undefined, RELEASE_ENV)).file)).toBe('orca')
    const named = { ...RELEASE_ENV, ORCA_FORK_CLOUD_PROVIDER_DEFAULT: 'orca' }
    expect(builtProvider((await bundle(DOMAIN, named)).file)).toBe('orca')
  }, 60_000)

  it('has nothing to check for a build made without the variable', async () => {
    const built = await bundle(undefined)
    const checked = runCheck(built.dir, undefined)
    expect(checked.status).toBe(0)
    expect(checked.stdout).toContain('BLACKFISH_CLOUD_DOMAIN is not set')
  }, 60_000)
})

describe('checkCloudDomainBuilt', () => {
  it('fails a directory with no bundle that reads the domain', () => {
    const dir = tempDir()
    writeFileSync(path.join(dir, 'other.js'), 'module.exports = 1\n')
    const { ok, lines } = checkCloudDomainBuilt([dir], { BLACKFISH_CLOUD_DOMAIN: DOMAIN })
    expect(ok).toBe(false)
    expect(lines[0]).toContain('no bundle reads')
  })
})

// The Dev build lane (dev-build.mjs) gives its Mac and server builds the domain as fork-sync does.
describe('dev build Blackfish domain', () => {
  it('takes the env first, else the secret, else nothing', () => {
    const secret = vi.fn(() => 'from-secret.example.test\n')
    expect(devCloudDomainEnv({ BLACKFISH_CLOUD_DOMAIN: DOMAIN }, secret)).toEqual({
      BLACKFISH_CLOUD_DOMAIN: DOMAIN
    })
    expect(secret).not.toHaveBeenCalled()
    expect(devCloudDomainEnv({ BLACKFISH_CLOUD_DOMAIN: ' ' }, secret)).toEqual({
      BLACKFISH_CLOUD_DOMAIN: 'from-secret.example.test'
    })
    expect(devCloudDomainEnv({}, () => null)).toEqual({})
  })

  it('passes it to both the Mac and the server build env', () => {
    const cloudEnv = { BLACKFISH_CLOUD_DOMAIN: DOMAIN }
    for (const env of [devMacBuildEnv('1.0.0-dev.1', {}, cloudEnv), devServerBuildEnv(cloudEnv)]) {
      expect(env.BLACKFISH_CLOUD_DOMAIN).toBe(DOMAIN)
      expect(env.ORCA_FORK_STABLY_CLOUD_DEFAULT).toBe('on')
      expect(env.ORCA_FORK_CLOUD_PROVIDER_DEFAULT).toBe('blackfish')
    }
    for (const env of [devMacBuildEnv('1.0.0-dev.1', {}, {}), devServerBuildEnv({})]) {
      expect(env.ORCA_FORK_CLOUD_PROVIDER_DEFAULT).toBeUndefined()
    }
  })

  it('refuses to publish a dev build without the domain, and builds one unpublished', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(() => requireDevCloudDomainEnv(true, () => ({}))).toThrow(
      /BLACKFISH_CLOUD_DOMAIN is missing/
    )
    expect(requireDevCloudDomainEnv(false, () => ({}))).toEqual({})
    expect(requireDevCloudDomainEnv(true, () => ({ BLACKFISH_CLOUD_DOMAIN: DOMAIN }))).toEqual({
      BLACKFISH_CLOUD_DOMAIN: DOMAIN
    })
  })
})
