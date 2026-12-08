import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import { UpdaterSetup } from '../../updater/lifecycle/updater-setup'
import { devTagsFromReleaseList, installForkDevUpdateSource } from './dev-update-feed'

const CURRENT = '1.4.280009'
const DEV_NEW = 'dev-aaaaaaaaaaaa'
const DEV_OLD = 'dev-bbbbbbbbbbbb'
const fetched: string[] = []
let manifests: Record<string, string | null> = {}
let stableTag: string | null = null

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.4.280009' }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter(),
    net: {
      fetch: async (url: string) => {
        fetched.push(url)
        if (url.startsWith('https://api.github.com/')) {
          const at = (day: number) => new Date(2026, 10, day).toISOString()
          return Response.json([
            { tag_name: 'v1.4.280009', draft: false, prerelease: false, published_at: at(20) },
            { tag_name: 'dev-notatagatall', draft: false, prerelease: true, published_at: at(29) },
            { tag_name: 'dev-cccccccccccc', draft: true, prerelease: true, published_at: at(30) },
            { tag_name: 'dev-bbbbbbbbbbbb', draft: false, prerelease: true, published_at: at(26) },
            { tag_name: 'dev-aaaaaaaaaaaa', draft: false, prerelease: true, published_at: at(27) }
          ])
        }
        const manifest = manifests[url.split('/releases/download/')[1]?.split('/')[0] ?? '']
        return manifest ? new Response(manifest) : new Response('', { status: 404 })
      }
    }
  }
})
vi.mock('../../updater/electron-updater-loader', () => ({
  loadElectronAutoUpdater: () => jsUpdater
}))
vi.mock('../../updater/mac-install/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: () => null
}))
vi.mock('../../updater/mac-install/macos-shipit-scheduling', () => ({
  configureMacShipItScheduling: () => {}
}))
vi.mock('../../updater/releases/updater-changelog', () => ({ fetchChangelog: async () => null }))
vi.mock('../../updater/releases/updater-latest-stable-release', () => ({
  fetchLatestStableReleaseTag: async () => ({ tag: stableTag })
}))
vi.mock('../../updater/releases/updater-prerelease-feed', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchNewerReleaseTagsWithReadiness: async () => ({
    state: stableTag ? 'ready' : 'no-newer',
    tags: stableTag ? [stableTag] : []
  })
}))

const feedUrls: string[] = []
const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: (options: { url: string }) => feedUrls.push(options.url),
  checkForUpdates: async () => {
    jsUpdater.emit('checking-for-update')
    jsUpdater.emit('update-not-available', { version: CURRENT })
  },
  downloadUpdate: async () => []
})

const manifestFor = (version: string): string => `version: ${version}\nfiles: []\n`

beforeEach(() => {
  fetched.length = 0
  feedUrls.length = 0
  stableTag = null
  manifests = {}
})

afterEach(() => {
  autoUpdater.removeAllListeners()
  app.removeAllListeners()
  powerMonitor.removeAllListeners()
  jsUpdater.removeAllListeners()
  installForkDevUpdateSource(() => undefined)
})

async function runCheck(channel: 'dev' | 'release' | undefined): Promise<string[]> {
  installForkDevUpdateSource(() => ({ forkUpdateChannel: channel }))
  const updater = new UpdaterSetup()
  updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })
  updater.checkForUpdatesFromMenu()
  await vi.waitFor(() =>
    expect(feedUrls.some((url) => url.includes('/releases/download/'))).toBe(true)
  )
  return feedUrls.filter((url) => url.includes('/releases/download/'))
}

it('lists only published dev pre-releases, newest first', () => {
  expect(
    devTagsFromReleaseList([
      { tag_name: 'dev-111111111111', draft: false, prerelease: true, published_at: '2026-11-01' },
      { tag_name: 'dev-222222222222', draft: false, prerelease: true, published_at: '2026-11-02' },
      { tag_name: 'dev-333333333333', draft: true, prerelease: true, published_at: '2026-11-03' },
      { tag_name: 'dev-444444444444', draft: false, prerelease: false, published_at: '2026-11-04' },
      { tag_name: 'v1.4.1', draft: false, prerelease: true, published_at: '2026-11-05' }
    ])
  ).toEqual(['dev-222222222222', 'dev-111111111111'])
  expect(devTagsFromReleaseList({ message: 'rate limited' })).toEqual([])
})

it.runIf(process.platform === 'darwin')(
  'the dev channel pins the newest dev build whose manifest is published',
  async () => {
    // The newest is still uploading (404); the older one is newer than the app and no release is.
    manifests = { [DEV_OLD]: manifestFor('1.4.280010-dev.7000') }
    stableTag = 'v1.4.280009'
    const urls = await runCheck('dev')
    expect(urls).toEqual([`https://github.com/saltyfireball/orca/releases/download/${DEV_OLD}`])
  }
)

it.runIf(process.platform === 'darwin')(
  'the dev channel keeps a newer release over a dev build',
  async () => {
    manifests = { [DEV_NEW]: manifestFor('1.4.280010-dev.7001') }
    stableTag = 'v1.4.280010'
    const urls = await runCheck('dev')
    expect(urls).toEqual(['https://github.com/saltyfireball/orca/releases/download/v1.4.280010'])
  }
)

it.runIf(process.platform === 'darwin')(
  'the dev channel offers nothing from a dev build that is not newer than the app',
  async () => {
    manifests = { [DEV_NEW]: manifestFor('1.4.280009-dev.7001') }
    stableTag = 'v1.4.280010'
    const urls = await runCheck('dev')
    expect(urls).toEqual(['https://github.com/saltyfireball/orca/releases/download/v1.4.280010'])
  }
)

it.runIf(process.platform === 'darwin')(
  'the release channel, set or unset, never reads the dev list',
  async () => {
    manifests = { [DEV_NEW]: manifestFor('1.4.280010-dev.7001') }
    stableTag = 'v1.4.280010'
    for (const channel of ['release', undefined] as const) {
      feedUrls.length = 0
      const urls = await runCheck(channel)
      expect(urls).toEqual(['https://github.com/saltyfireball/orca/releases/download/v1.4.280010'])
    }
    expect(fetched.some((url) => url.startsWith('https://api.github.com/'))).toBe(false)
  }
)

it.runIf(process.platform === 'darwin')(
  'the dev channel checks again within ten minutes of the last check, the release channel a day later',
  async () => {
    manifests = { [DEV_NEW]: manifestFor('1.4.280010-dev.7001') }
    stableTag = 'v1.4.280009'
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      for (const channel of ['dev', 'release'] as const) {
        feedUrls.length = 0
        const pinned = () => feedUrls.filter((url) => url.includes('/releases/download/'))
        installForkDevUpdateSource(() => ({ forkUpdateChannel: channel }))
        const updater = new UpdaterSetup()
        updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })
        await vi.advanceTimersByTimeAsync(9 * 60 * 1000)
        expect(pinned()).toEqual([])
        await vi.advanceTimersByTimeAsync(channel === 'dev' ? 60 * 1000 : 23 * 60 * 60 * 1000)
        if (channel === 'dev') {
          await vi.waitFor(() =>
            expect(pinned()).toContain(
              `https://github.com/saltyfireball/orca/releases/download/${DEV_NEW}`
            )
          )
        } else {
          expect(pinned()).toEqual([])
        }
        vi.clearAllTimers()
      }
    } finally {
      vi.useRealTimers()
    }
  }
)
