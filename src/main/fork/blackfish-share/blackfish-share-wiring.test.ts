// BAD-1890: with the cloud provider set to Blackfish, the desktop's real share and feed code talks
// to the real share Worker (cloud/apps/blackfish-share, run locally in workerd by wrangler dev).
// Only `electron` is stood in: net.fetch is the real global fetch.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '1.4.311001', getPath: () => tmpdir() },
  net: { fetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init) }
}))

import {
  type LocalShareWorker,
  startLocalShareWorker
} from '../../../../cloud/apps/blackfish-share/test/local-share-worker.mjs'
import { ARTIFACT_HANDLERS } from '../../../cli/artifacts/artifacts'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { ArtifactCloudService } from '../../artifacts/artifact-cloud-service'
import { resolveArtifactCloudApiUrl } from '../../artifacts/artifact-cloud-config'
import { PluginKillListService } from '../../plugins/catalog/plugin-kill-list-service'
import { fetchPluginInstallStats } from '../../plugins/catalog/plugin-install-stats-service'
import { skillPackageDownloadOrigins } from '../../skills/runtime-transfer/skill-package-download-origins'
import { fetchNudge } from '../../updater/nudges/nudge-campaign'
import { fetchChangelog } from '../../updater/releases/updater-changelog'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { FORK_CLOUD_DOMAIN_MISSING_MESSAGE } from './blackfish-share-hosts'

let worker: LocalShareWorker
let userDataPath = ''
// The real domain is configuration, never source text: tests use a reserved example name.
const BLACKFISH = { forkCloudProvider: 'blackfish', forkCloudDomain: 'example.test' }

beforeAll(async () => {
  worker = await startLocalShareWorker()
}, 120_000)

afterAll(async () => {
  await worker?.stop()
})

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'blackfish-share-wiring-'))
  installForkStablyCloudSource(() => BLACKFISH)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  installForkStablyCloudSource(() => undefined)
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('orca artifacts share with the provider set to Blackfish', () => {
  it('publishes through the real CLI handler and artifact service to the Worker, and the link opens the page', async () => {
    const service = new ArtifactCloudService(userDataPath, () => true)
    const file = join(userDataPath, 'garden-plan.md')
    writeFileSync(file, '# Garden plan\n\nTomatoes go in the **south** bed.\n')
    vi.stubEnv('ORCA_CLOUD_AUTH_TOKEN', await worker.token('acct_wiring'))
    const printed: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      printed.push(String(line))
    })
    const call = vi.fn(async (method: string, params: unknown) => {
      if (method === 'settings.get') {
        return { result: { settings: { artifactSharingEnabled: true } } }
      }
      if (method === 'artifacts.share') {
        return {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI sends an ArtifactWriteRequest.
          result: await service.share(params as Parameters<ArtifactCloudService['share']>[0])
        }
      }
      throw new Error(`unexpected ${method}`)
    })

    await ARTIFACT_HANDLERS['artifacts share']({
      flags: new Map([
        ['file', file],
        ['api-url', worker.origin]
      ]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
      client: { call } as unknown as HandlerContext['client'],
      cwd: userDataPath,
      json: true
    })

    const output: { result: { shareUrl: string } } = JSON.parse(printed.join('\n'))
    const shareUrl = output.result.shareUrl
    expect(shareUrl.startsWith(`${worker.origin}/a/`)).toBe(true)
    const page = await fetch(shareUrl)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('<strong>south</strong>')

    // BAD-2164: Settings > Shared links lists it from this read and stops it with this delete.
    const auth = {
      authToken: process.env.ORCA_CLOUD_AUTH_TOKEN,
      apiUrl: worker.origin
    }
    const listed = await service.list(auth)
    const slug = listed.status === 'ok' ? listed.value.artifacts[0]!.artifact.slug : ''
    expect(shareUrl.endsWith(`/a/${slug}`)).toBe(true)
    expect(await service.delete(slug, auth)).toMatchObject({ status: 'ok' })
    expect((await fetch(shareUrl)).status).toBe(404)
  })

  it('defaults the share address to the configured share host and calls nothing without a domain', () => {
    expect(resolveArtifactCloudApiUrl(undefined, {}, true)).toBe('https://share.example.test')
    expect(resolveArtifactCloudApiUrl('https://share.example.test', {}, true)).toBe(
      'https://share.example.test'
    )
    expect(skillPackageDownloadOrigins(false)).toContain('https://share.example.test')
    installForkStablyCloudSource(() => ({ forkCloudProvider: 'blackfish' }))
    expect(() => resolveArtifactCloudApiUrl(undefined, {}, true)).toThrow(
      FORK_CLOUD_DOMAIN_MISSING_MESSAGE
    )
    installForkStablyCloudSource(() => ({ forkStablyCloudEnabled: true }))
    expect(resolveArtifactCloudApiUrl(undefined, {}, true)).toBe('https://share.onorca.dev')
    expect(() => resolveArtifactCloudApiUrl('https://share.example.test', {}, true)).toThrow()
    expect(skillPackageDownloadOrigins(false)).not.toContain('https://share.example.test')
  })

  it('parses links from the build domain share host', async () => {
    vi.stubGlobal('BLACKFISH_CLOUD_DOMAIN', 'example.test')
    vi.resetModules()
    const { parseSkillShareId } = await import('../../../shared/skills/sharing/skill-share-link')
    expect(parseSkillShareId('https://share.example.test/skills/share/abc123')).toBe('abc123')
    expect(parseSkillShareId('https://share.elsewhere.test/skills/share/abc123')).toBeNull()
  })
})

describe('feeds with the provider set to Blackfish', () => {
  it('fetchNudge, fetchChangelog and the plugin services read the Worker feeds', async () => {
    const requested: string[] = []
    const realFetch = globalThis.fetch
    // The feeds host is feeds.example.test here; send its requests to the local Worker.
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      requested.push(url.toString())
      if (url.hostname !== 'feeds.example.test') {
        throw new Error(`unexpected host ${url.hostname}`)
      }
      return realFetch(`${worker.origin}${url.pathname}`, init)
    })

    expect(await fetchNudge()).toBeNull() // the published nudge names no campaign
    const changelog = await fetchChangelog('1.4.311001', '1.4.310002')
    expect(changelog).toBeNull() // entries without media are not shown, as upstream
    const killList = await new PluginKillListService({ pluginsDataDir: userDataPath }).refresh()
    expect(killList).toMatchObject({ version: 1, plugins: [] })
    expect(await fetchPluginInstallStats()).toEqual({ generatedAt: null, installs: {} })

    expect(requested).toEqual([
      'https://feeds.example.test/whats-new/nudge.json',
      'https://feeds.example.test/whats-new/changelog.json',
      'https://feeds.example.test/plugins/kill-list.json',
      'https://feeds.example.test/plugins/stats.json'
    ])
  })
})
