// Hosted cloud switch (BAD-896, BAD-1887): every hosted service's address comes from the provider
// resolver in src/shared/fork/stably-cloud.ts. A main-process file that names an upstream host
// (onorca.dev, orca.dev) itself would bypass the switch, so a host that arrives in an upstream merge
// fails here until it reads the resolver. Blackfish's domain is a build define or a setting, never
// a literal.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  FORK_CLOUD_SERVICES,
  ORCA_CLOUD_SERVICE_URLS,
  blackfishCloudServiceUrl,
  cleanForkCloudDomain,
  forkCloudServiceUrlFor
} from '../../../shared/fork/stably-cloud'

const ROOT = join(import.meta.dirname, '..', '..', '..', '..')
// The stock files that call a hosted service, and the resolver call each makes for its address:
// sign-in and relay director, share links, connector, push gateway, what's-new nudge and
// changelog, plugin install counts and safety list.
const READERS = new Map<string, RegExp>([
  [
    'src/main/orca-profiles/cloud-auth/profile-cloud-auth-config.ts',
    /forkCloudServiceUrl\('login'\)[\s\S]*forkCloudServiceUrl\('relay'\)/
  ],
  ['src/main/artifacts/artifact-cloud-config.ts', /forkCloudServiceUrl\('share'\)/],
  ['src/main/connector-cloud/connector-origin.ts', /forkCloudServiceUrl\('connector'\)/],
  ['src/main/runtime/push/push-gateway-origin.ts', /currentForkCloudServiceUrl\('push'\)/],
  ['src/main/updater/nudges/nudge-campaign.ts', /forkCloudFeedUrl\(/],
  ['src/main/updater/releases/updater-changelog.ts', /forkCloudFeedUrl\(/],
  ['src/main/plugins/catalog/plugin-install-stats-service.ts', /forkCloudFeedUrl\(/],
  ['src/main/plugins/catalog/plugin-kill-list-service.ts', /forkCloudFeedUrl\(/]
])
// First-party host checks that must accept the provider's hosts, not a fixed list.
const HOST_CHECKS = new Map<string, string>([
  ['src/main/artifacts/artifact-cloud-config.ts', 'isCurrentForkCloudHost']
])
const HOST = /https?:\/\/[a-z0-9.-]*(?:onorca\.dev|orca\.dev)\b/

function filesNamingAHost(): string[] {
  const listed = execFileSync('git', ['ls-files', 'src/main'], {
    cwd: ROOT,
    encoding: 'utf8',
    // src/main lists past a megabyte; Bun's default buffer is smaller.
    maxBuffer: 64 * 1024 * 1024
  })
  return listed
    .split('\n')
    .filter(
      (file) => /\.tsx?$/.test(file) && !/\.(test|fixture)\.|test-fixture|__fixtures__/.test(file)
    )
    .filter((file) =>
      readFileSync(join(ROOT, file), 'utf8')
        .split('\n')
        .some((line) => HOST.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line))
    )
}

describe('hosted service addresses in the main process', () => {
  it('no file names an upstream host; addresses come from the resolver', () => {
    expect(filesNamingAHost()).toEqual([])
  })

  it('each stock caller reads its address from the resolver', () => {
    for (const [file, call] of READERS) {
      expect(readFileSync(join(ROOT, file), 'utf8'), file).toMatch(call)
    }
    for (const [file, call] of HOST_CHECKS) {
      expect(readFileSync(join(ROOT, file), 'utf8'), file).toContain(call)
    }
  })
})

describe('the provider host tables', () => {
  it('Blackfish serves every service at https://<service>.<domain>, the domain a setting or the build', () => {
    for (const service of FORK_CLOUD_SERVICES) {
      expect(blackfishCloudServiceUrl(service, 'example.test')).toBe(
        `https://${service}.example.test`
      )
      expect(
        forkCloudServiceUrlFor({ forkCloudProvider: 'blackfish' }, service, {
          buildDomain: 'example.test'
        })
      ).toBe(`https://${service}.example.test`)
      expect(
        forkCloudServiceUrlFor({ forkCloudProvider: 'blackfish' }, service, { buildDomain: null })
      ).toBeNull()
    }
    expect(cleanForkCloudDomain(' Example.TEST. ')).toBe('example.test')
    for (const bad of ['example', 'https://example.test', 'example.test/x', 'a..test', '']) {
      expect(cleanForkCloudDomain(bad), bad).toBeNull()
    }
  })

  it("Orca's table is the addresses the stock app called before the resolver", () => {
    expect(ORCA_CLOUD_SERVICE_URLS).toEqual({
      login: 'https://login.onorca.dev',
      connector: 'https://connector.orca.dev',
      share: 'https://share.onorca.dev',
      push: 'https://push.onorca.dev',
      relay: 'https://relay.onorca.dev',
      feeds: 'https://orca.dev'
    })
  })

  it('the Workers name the same services (cloud/packages/blackfish-worker-kit)', () => {
    const kit = readFileSync(join(ROOT, 'cloud/packages/blackfish-worker-kit/src/hosts.ts'), 'utf8')
    const listed = kit.match(/BLACKFISH_SERVICES[^=]*=\s*\[([^\]]*)\]/)?.[1] ?? ''
    expect(listed.match(/'[a-z-]+'/g)?.map((name) => name.slice(1, -1))).toEqual([
      ...FORK_CLOUD_SERVICES
    ])
  })
})
