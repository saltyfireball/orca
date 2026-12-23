// Hosted cloud switch (BAD-896, BAD-1887, BAD-1890): every hosted service's address comes from the
// provider. The connector and the push gateway read the resolver in stably-cloud-source.ts and name
// no upstream host; sign-in and the relay director (blackfish-login-config.ts, BAD-1888), share
// links and the feeds (blackfish-share-hosts.ts, BAD-1890) keep upstream's literal and pass it
// through the provider, which keeps the switch. A new
// upstream host that arrives in a merge fails here until it reads one of the two. Blackfish's domain
// is a build define or a setting, never a literal.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  FORK_CLOUD_SERVICES,
  ORCA_CLOUD_SERVICE_URLS,
  blackfishCloudServiceUrl,
  blackfishServiceOrigin,
  forkCloudDomain,
  cleanForkCloudDomain,
  forkCloudServiceUrlFor
} from '../../../shared/fork/stably-cloud'

const ROOT = join(import.meta.dirname, '..', '..', '..', '..')
// The stock files that name no host and read the resolver for their address.
const READERS = new Map<string, RegExp>([
  ['src/main/connector-cloud/connector-origin.ts', /requireForkCloudServiceUrl\('connector'\)/],
  ['src/main/runtime/push/push-gateway-origin.ts', /currentForkCloudServiceUrl\('push'\)/],
  ['src/main/bots/tool-oauth/bot-tool-oauth-document.ts', /!forkSignsToolsInAsOrca\(\) \|\|/]
])
// The stock files that keep upstream's literal and pass it through the provider: sign-in and the
// relay director (BAD-1888), share links and the feeds (BAD-1890).
const PASSED_THROUGH = new Map<string, string>([
  ['src/main/orca-profiles/cloud-auth/profile-cloud-auth-config.ts', 'forkSignInService'],
  ['src/main/artifacts/artifact-cloud-config.ts', 'forkShareApiDefault'],
  ['src/main/plugins/catalog/plugin-install-stats-service.ts', 'requireForkFeedUrl'],
  ['src/main/plugins/catalog/plugin-kill-list-service.ts', 'requireForkFeedUrl'],
  ['src/main/updater/nudges/nudge-campaign.ts', 'forkFeedUrl'],
  ['src/main/updater/releases/updater-changelog.ts', 'forkFeedUrl']
])
// Names Orca's client document as an id, and the file that reads it asks the provider first.
const NAMED_AS_ID = 'src/main/bots/tool-oauth/bot-tool-oauth.ts'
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
  it('only the pass-through files name an upstream host', () => {
    expect(filesNamingAHost().toSorted()).toEqual(
      [...PASSED_THROUGH.keys(), NAMED_AS_ID].toSorted()
    )
  })

  it('each stock caller reads its address from the provider', () => {
    for (const [file, call] of READERS) {
      expect(readFileSync(join(ROOT, file), 'utf8'), file).toMatch(call)
    }
    for (const [file, call] of PASSED_THROUGH) {
      expect(readFileSync(join(ROOT, file), 'utf8'), file).toContain(call)
    }
  })
})

describe('the provider host tables', () => {
  it('Blackfish serves every service at https://<service>.<domain>, the domain a setting or the build', () => {
    for (const service of FORK_CLOUD_SERVICES) {
      expect(blackfishServiceOrigin(service, 'example.test')).toBe(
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
    // BAD-1889's names for the same readers.
    expect(blackfishCloudServiceUrl({ forkCloudDomain: 'example.test' }, 'relay')).toBe(
      'https://relay.example.test'
    )
    expect(forkCloudDomain({ forkCloudDomain: 'Example.Test' }, null)).toBe('example.test')
    expect(forkCloudDomain({}, null)).toBeNull()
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
