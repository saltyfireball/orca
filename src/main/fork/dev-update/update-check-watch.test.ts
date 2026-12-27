// BAD-1990: a running app on the dev channel keeps checking, picks up the next dev build or
// release within the 10 minute cadence, and writes each check to the trace. Runs UpdaterSetup's
// real automatic checks (its one-shot timer chain, the dev lookup, the release feed and the
// version compare) on fake timers, with GitHub answered at electron's net and the main HTTP
// client, and the trace written by the real file sink.
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import { UpdaterSetup } from '../../updater/lifecycle/updater-setup'
import { setMainHttpClient } from '../../network/http-client'
import { createLocalFileSink } from '../../observability/local-file-sink'
import { flushActiveSink, setActiveSink } from '../../observability/tracer'
import { installForkDevUpdateSource } from './dev-update-feed'

const REPO = 'https://github.com/saltyfireball/orca'
const DEV_LIST = 'https://api.github.com/repos/saltyfireball/orca/releases?per_page=30'
const RUNNING = { tag: 'dev-0123456789ab', version: '1.4.500002-dev.4000' }
const NEXT_DEV = { tag: 'dev-fedcba987654', version: '1.4.500002-dev.4001' }
const MINUTE = 60 * 1000

type Answer = { status: number; body?: string; location?: string }
let answers: Record<string, Answer | null> = {}
const requested: string[] = []
/** Held requests: the URL answers only once the test releases it. */
const held = new Map<string, () => void>()

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getVersion: () => '1.4.500002-dev.4000'
    }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter(),
    net: {
      fetch: async (url: string) => answer(url),
      request: ({ url, redirect }: { url: string; redirect: string }) => {
        const request = Object.assign(new EventEmitter(), {
          abort: () => {},
          end: () => {
            requested.push(`HEAD ${url}`)
            const reply = answers[url] ?? { status: 200 }
            queueMicrotask(() => {
              if (reply.location && redirect === 'manual') {
                request.emit('redirect', reply.status, 'HEAD', reply.location)
              } else {
                request.emit('response', { statusCode: reply.status })
              }
            })
          }
        })
        return request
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
// The proxy session is set up from app settings at startup, which this test does not run.
vi.mock('../../updater/lifecycle/electron-updater-proxy-session', () => ({
  prepareElectronUpdaterProxySession: () => {},
  applyProxyToElectronUpdaterSession: async () => {},
  handleElectronUpdaterProxyLogin: () => {}
}))
vi.mock('../../updater/releases/updater-changelog', () => ({
  fetchChangelog: async () => null
}))

async function answer(url: string): Promise<Response> {
  requested.push(`GET ${url}`)
  const release = held.get(url)
  if (release) {
    await new Promise<void>((resolve) => held.set(url, resolve))
  }
  const reply = answers[url]
  if (!reply) {
    throw new TypeError('fetch failed')
  }
  return new Response(reply.body ?? '', { status: reply.status })
}

function hold(url: string): () => void {
  held.set(url, () => {})
  return () => {
    const release = held.get(url)
    held.delete(url)
    release?.()
  }
}

/** electron-updater's generic provider: reads the pinned feed's manifest and compares versions. */
const feedUrls: string[] = []
const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: (options: { url: string }) => feedUrls.push(options.url),
  checkForUpdates: async () => {
    jsUpdater.emit('checking-for-update')
    const manifest = answers[`${feedUrls.at(-1)}/latest-mac.yml`]?.body ?? ''
    const version = /version: (\S+)/.exec(manifest)?.[1]
    if (version && version !== RUNNING.version) {
      jsUpdater.emit('update-available', { version })
    } else {
      jsUpdater.emit('update-not-available', { version: RUNNING.version })
    }
  },
  downloadUpdate: async () => []
})

const manifest = (version: string): Answer => ({
  status: 200,
  body: `version: ${version}\nfiles:\n  - url: Blackfish-${version}-arm64-mac.zip\n`
})
const atom = (...tags: string[]): Answer => ({
  status: 200,
  body: `<feed>${tags
    .map(
      (tag) =>
        `<entry><updated>2026-12-01T00:00:00Z</updated><link rel="alternate" href="${REPO}/releases/tag/${tag}"/></entry>`
    )
    .join('')}</feed>`
})
const devList = (...builds: { tag: string }[]): Answer => ({
  status: 200,
  body: JSON.stringify(
    builds.map(({ tag }, index) => ({
      tag_name: tag,
      draft: false,
      prerelease: true,
      published_at: new Date(Date.UTC(2026, 11, 10 - index)).toISOString()
    }))
  )
})

/** GitHub as it stands right after the relaunch: the running Dev build is the newest build. */
function githubWithRunningBuildNewest(): void {
  answers = {
    [DEV_LIST]: devList(RUNNING),
    [`${REPO}/releases/download/${RUNNING.tag}/latest-mac.yml`]: manifest(RUNNING.version),
    [`${REPO}/releases.atom`]: atom('v1.4.500001'),
    [`${REPO}/releases/latest`]: {
      status: 302,
      location: `${REPO}/releases/tag/v1.4.500001`
    },
    [`${REPO}/releases/download/v1.4.500001/latest-mac.yml`]: manifest('1.4.500001')
  }
}

function publishNextDevBuild(): void {
  answers[DEV_LIST] = devList(NEXT_DEV, RUNNING)
  answers[`${REPO}/releases/download/${NEXT_DEV.tag}/latest-mac.yml`] = manifest(NEXT_DEV.version)
}

let sink: ReturnType<typeof createLocalFileSink> | null = null
let traceDir = ''
let tracePath = ''
const platform = process.platform

beforeAll(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
})
afterAll(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  })
  traceDir = mkdtempSync(join(tmpdir(), 'bad-1990-trace-'))
  tracePath = join(traceDir, 'main.trace.ndjson')
  sink = createLocalFileSink({ filePath: tracePath, batchWindowMs: 0 })
  setActiveSink(sink)
  feedUrls.length = 0
  requested.length = 0
  held.clear()
  installForkDevUpdateSource(() => ({ forkUpdateChannel: 'dev' }))
  setMainHttpClient({
    fetch: async (url: string) => answer(url),
    proxySession: () => null
  })
  githubWithRunningBuildNewest()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  setActiveSink(null)
  setMainHttpClient(null)
  rmSync(traceDir, { recursive: true, force: true })
  autoUpdater.removeAllListeners()
  app.removeAllListeners()
  powerMonitor.removeAllListeners()
  jsUpdater.removeAllListeners()
  installForkDevUpdateSource(() => undefined)
})

type Crumb = { name: string; data: Record<string, unknown> }

/** The trace once the sink has written everything: its batch timer is faked, its file I/O is not. */
async function breadcrumbs(prefix = 'updater_check'): Promise<Crumb[]> {
  await vi.advanceTimersByTimeAsync(0)
  await sink?.flushAsync()
  return readBreadcrumbs(prefix)
}

function readBreadcrumbs(prefix: string): Crumb[] {
  flushActiveSink()
  let text = ''
  try {
    text = readFileSync(tracePath, 'utf8')
  } catch {
    return []
  }
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((span) => span.name === 'crash.breadcrumb')
    .map((span) => ({
      name: span.attributes['breadcrumb.name'],
      data: span.attributes['breadcrumb.data']
    }))
    .filter((crumb) => String(crumb.name).startsWith(prefix))
}

const devListReads = (): number => requested.filter((line) => line === `GET ${DEV_LIST}`).length
const pinnedNextDev = (): boolean => feedUrls.includes(`${REPO}/releases/download/${NEXT_DEV.tag}`)

/** The real updater, with two of its own steps callable from the test. */
class TestUpdater extends UpdaterSetup {
  /** Another path settles the updater's status (any result state ends the active attempt). */
  settleStatusElsewhere(): void {
    this['updater'].status.send({ state: 'idle' })
  }

  /** What a wake or focus check runs. */
  runWakeCheck(): boolean {
    return this['updater'].checks.runInBackground()
  }
}

/** The app just relaunched from an update: its last check was a few minutes ago. */
function launch(): TestUpdater {
  const updater = new TestUpdater()
  const lastCheck = Date.now() - 3 * MINUTE
  updater.setupAutoUpdater(null, {
    getLastUpdateCheckAt: () => lastCheck,
    // Download and install by themselves, as the installed app does.
    getAutomaticUpdateMode: () => 'auto',
    setLastUpdateCheckAt: () => {}
  })
  return updater
}

it('checks every 10 minutes after a relaunch, offers the next dev build, and traces each check', async () => {
  const updater = launch()
  await vi.advanceTimersByTimeAsync(10 * MINUTE + 1000)
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(devListReads()).toBe(2)
  expect(updater.getUpdateStatus().state).toBe('not-available')
  publishNextDevBuild()
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(pinnedNextDev()).toBe(true)
  expect(updater.getUpdateStatus()).toMatchObject({
    version: NEXT_DEV.version
  })

  const crumbs = await breadcrumbs()
  expect(crumbs.filter((crumb) => crumb.name === 'updater_check_started')).toHaveLength(3)
  expect(
    crumbs.filter((crumb) => crumb.name === 'updater_check_result').map((c) => c.data.outcome)
  ).toEqual(['not-available', 'not-available', 'available'])
  expect(crumbs.find((crumb) => crumb.name === 'updater_check_started')?.data).toMatchObject({
    trigger: 'automatic',
    channel: 'dev',
    app_version: RUNNING.version
  })
  expect(crumbs.at(-1)?.data).toMatchObject({
    outcome: 'available',
    version: NEXT_DEV.version,
    feed_url: `${REPO}/releases/download/${NEXT_DEV.tag}`
  })
})

it('a release of the same X.Y.Z is newer than the running X.Y.Z-dev.N build and is offered', async () => {
  const updater = launch()
  answers[DEV_LIST] = devList(NEXT_DEV, RUNNING)
  answers[`${REPO}/releases/download/${NEXT_DEV.tag}/latest-mac.yml`] = manifest(NEXT_DEV.version)
  answers[`${REPO}/releases.atom`] = atom('v1.4.500002', 'v1.4.500001')
  answers[`${REPO}/releases/latest`] = {
    status: 302,
    location: `${REPO}/releases/tag/v1.4.500002`
  }
  answers[`${REPO}/releases/download/v1.4.500002/latest-mac.yml`] = manifest('1.4.500002')
  await vi.advanceTimersByTimeAsync(10 * MINUTE + 1000)
  expect(feedUrls.at(-1)).toBe(`${REPO}/releases/download/v1.4.500002`)
  expect(updater.getUpdateStatus()).toMatchObject({ version: '1.4.500002' })
  expect(pinnedNextDev()).toBe(false)
})

it('a check whose attempt another status ended before it launched does not stop later checks', async () => {
  const updater = launch()
  // The check's dev lookup is slow; meanwhile another path settles the updater's status, which
  // ends the check's attempt. Stock Orca then left its launch flag set: every later check skipped.
  const releaseDevList = hold(DEV_LIST)
  await vi.advanceTimersByTimeAsync(10 * MINUTE + 1000)
  expect(devListReads()).toBe(1)
  updater.settleStatusElsewhere()
  releaseDevList()
  await vi.advanceTimersByTimeAsync(1000)
  publishNextDevBuild()
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(pinnedNextDev()).toBe(true)
  const repaired = (await breadcrumbs()).find((crumb) => crumb.name === 'updater_check_repaired')
  expect(repaired?.data).toMatchObject({
    repaired: 'orphaned-launch,timer',
    launch_pending: true
  })
  expect(
    (await breadcrumbs()).find((crumb) => crumb.name === 'updater_check_result')?.data
  ).toMatchObject({ outcome: 'idle' })
})

it('a background check that a Check for Updates click joined still arms the next check', async () => {
  const updater = launch()
  const releaseDevList = hold(DEV_LIST)
  await vi.advanceTimersByTimeAsync(10 * MINUTE + 1000)
  // The click joins the running check, which then ends user-initiated: stock Orca arms no timer
  // after a user-initiated check, and this one's timer had already fired.
  updater.checkForUpdatesFromMenu()
  releaseDevList()
  await vi.advanceTimersByTimeAsync(2000)
  expect(updater.getUpdateStatus().state).toBe('not-available')
  publishNextDevBuild()
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  expect(pinnedNextDev()).toBe(true)
  expect(
    (await breadcrumbs()).find((crumb) => crumb.name === 'updater_check_repaired')?.data
  ).toMatchObject({ repaired: 'timer', timer_armed: false })
})

it('a skipped check is traced with what held it, once per reason an hour', async () => {
  const updater = launch()
  const releaseDevList = hold(DEV_LIST)
  await vi.advanceTimersByTimeAsync(10 * MINUTE + 1000)
  // While the check is in flight, wake and focus checks are skipped; the trace says why.
  expect(updater.runWakeCheck()).toBe(false)
  expect(updater.runWakeCheck()).toBe(false)
  const skipped = (await breadcrumbs()).filter((crumb) => crumb.name === 'updater_check_skipped')
  expect(skipped).toHaveLength(1)
  expect(skipped[0].data).toMatchObject({
    launch_pending: true,
    enabled: true,
    channel: 'dev'
  })
  releaseDevList()
  await vi.advanceTimersByTimeAsync(1000)
})

it('a download that never ends holds every later check, and the watch traces the overdue check with why', async () => {
  const download = jsUpdater.downloadUpdate
  jsUpdater.downloadUpdate = () => new Promise<never[]>(() => {})
  try {
    const updater = launch()
    publishNextDevBuild()
    await vi.advanceTimersByTimeAsync(10 * MINUTE + 1000)
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'downloading',
      version: NEXT_DEV.version
    })
    // The 10 minute checks are skipped while it downloads; the update nudge poll (every 30
    // minutes) finds no check started for three intervals.
    await vi.advanceTimersByTimeAsync(55 * MINUTE)
    const crumbs = await breadcrumbs()
    expect(crumbs.filter((crumb) => crumb.name === 'updater_check_started')).toHaveLength(1)
    expect(crumbs.find((crumb) => crumb.name === 'updater_check_skipped')?.data).toMatchObject({
      state: 'downloading'
    })
    expect(crumbs.find((crumb) => crumb.name === 'updater_check_overdue')?.data).toMatchObject({
      state: 'downloading',
      channel: 'dev'
    })
  } finally {
    jsUpdater.downloadUpdate = download
  }
})
