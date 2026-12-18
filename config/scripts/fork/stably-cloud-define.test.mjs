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

async function serverBuildDefault(
  value,
  provider,
  read = 'forkStablyCloudBuildDefault',
  domain,
  { company, companyUrl, entry = 'src/shared/fork/stably-cloud.ts' } = {}
) {
  vi.stubEnv(NAME, value ?? '')
  vi.stubEnv('ORCA_FORK_CLOUD_PROVIDER_DEFAULT', provider ?? '')
  vi.stubEnv('BLACKFISH_CLOUD_DOMAIN', domain ?? '')
  vi.stubEnv('BLACKFISH_COMPANY_NAME', company ?? '')
  vi.stubEnv('BLACKFISH_COMPANY_URL', companyUrl ?? '')
  vi.resetModules()
  const { ORCAD_COMMONJS_MODULE_OPTIONS } =
    await import('../orcad-distribution/server-bundle/orcad-entry-build.mjs')
  const dir = mkdtempSync(path.join(tmpdir(), 'stably-cloud-define-'))
  dirs.push(dir)
  const outfile = path.join(dir, 'reader.cjs')
  await build({
    entryPoints: [path.join(root, entry)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    define: { ...ORCAD_COMMONJS_MODULE_OPTIONS.define },
    logLevel: 'error'
  })
  // A child process: this test run's own define of the name must not stand in for the bundle's.
  const runner = path.join(dir, 'run.cjs')
  writeFileSync(runner, `console.log(String(require(${JSON.stringify(outfile)}).${read}()))`)
  const printed = execFileSync(process.execPath, [runner], { encoding: 'utf8' }).trim()
  return read === 'forkStablyCloudBuildDefault' ? printed === 'true' : printed
}

const serverProviderDefault = (value, provider) =>
  serverBuildDefault(value, provider, 'forkCloudProviderBuildDefault')

const serverDomain = (domain) =>
  serverBuildDefault(undefined, undefined, 'blackfishCloudBuildDomain', domain)

// BAD-1950: who makes Blackfish, from the build env like the domain.
const serverCompany = (company) =>
  serverBuildDefault(undefined, undefined, 'forkBrandCompany', undefined, {
    company,
    entry: 'src/shared/fork/brand/fork-brand.ts'
  })

// BAD-1953: the maker's website, from the build env like the name.
const serverCompanyUrl = (companyUrl) =>
  serverBuildDefault(undefined, undefined, 'forkBrandCompanyUrl', undefined, {
    companyUrl,
    entry: 'src/shared/fork/brand/fork-brand.ts'
  })

describe('server bundle cloud default', () => {
  it('is on when the build sets the default on', async () => {
    expect(await serverBuildDefault('on')).toBe(true)
  })

  it('is off for a build that sets nothing or anything else', async () => {
    expect(await serverBuildDefault(undefined)).toBe(false)
    expect(await serverBuildDefault('off')).toBe(false)
  })

  // BAD-1887: a named provider wins; with none named the switch above decides.
  it('carries the named cloud provider, and falls back to the switch', async () => {
    expect(await serverProviderDefault('on', 'blackfish')).toBe('blackfish')
    expect(await serverProviderDefault(undefined, 'none')).toBe('none')
    expect(await serverProviderDefault('on', undefined)).toBe('orca')
    expect(await serverProviderDefault(undefined, 'elsewhere')).toBe('none')
  })

  // BAD-1887: Blackfish Cloud's domain comes from the build env, never from the repo.
  it('carries the Blackfish domain the build names, and none when it names none', async () => {
    expect(await serverDomain('blackfish.example.test')).toBe('blackfish.example.test')
    expect(await serverDomain(undefined)).toBe('null')
    expect(await serverDomain('not a domain')).toBe('null')
  })

  // BAD-1950: the maker name comes from the build env (a repository secret), never from the repo;
  // the app's electron-vite defines carry it the same way.
  it('carries the maker name the build names, and none when it names none', async () => {
    expect(await serverCompany('Example Works')).toBe('Example Works')
    expect(await serverCompany(undefined)).toBe('null')
    const { withForkBuildDefines } = await import('../../build-plugins/fork-build-defines.ts')
    expect(
      withForkBuildDefines({}, { BLACKFISH_COMPANY_NAME: ' Example Works ' }).BLACKFISH_COMPANY_NAME
    ).toBe('"Example Works"')
    expect(withForkBuildDefines({}, {}).BLACKFISH_COMPANY_NAME).toBe('""')
  })

  // BAD-1953: the maker's website the same way; one that is not an http(s) URL is never a link.
  it('carries the maker website the build names, and none when it names none', async () => {
    expect(await serverCompanyUrl('https://maker.example.test')).toBe('https://maker.example.test')
    expect(await serverCompanyUrl(undefined)).toBe('null')
    expect(await serverCompanyUrl('not a url')).toBe('null')
    const { withForkBuildDefines } = await import('../../build-plugins/fork-build-defines.ts')
    expect(
      withForkBuildDefines({}, { BLACKFISH_COMPANY_URL: ' https://maker.example.test ' })
        .BLACKFISH_COMPANY_URL
    ).toBe('"https://maker.example.test"')
    expect(withForkBuildDefines({}, {}).BLACKFISH_COMPANY_URL).toBe('""')
  })
})
