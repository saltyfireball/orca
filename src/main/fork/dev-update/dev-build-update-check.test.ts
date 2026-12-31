// BAD-1854: a Dev build on the newest dev build checks for updates without a failure, and every
// failed check (and failed dev lookup) is written to the trace with its stage, URL and status.
// Runs UpdaterSetup's real check: the real dev lookup, release feed, latest-release lookup and
// manifest probes, with GitHub answered at electron's net and the main HTTP client, and the
// trace written by the real file sink.
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { app, autoUpdater, net, powerMonitor } from 'electron'
import { UpdaterSetup } from '../../updater/lifecycle/updater-setup'
import { setMainHttpClient } from '../../network/http-client'
import { createLocalFileSink } from '../../observability/local-file-sink'
import { flushActiveSink, setActiveSink } from '../../observability/tracer'
import { installForkDevUpdateSource } from './dev-update-feed'

const REPO = 'https://github.com/saltyfireball/orca'
const DEV_TAG = 'dev-0123456789ab'
const DEV_VERSION = '1.4.500002-dev.4000'

/** What each URL answers: a status, or null for no answer (a timed-out or dropped request). */
let answers: Record<string, { status: number; body?: string; location?: string } | null> = {}
const requested: string[] = []
/** Holds electron's fetch of a URL until it settles. */
let beforeFetch: (url: string) => Promise<void> | void = () => {}
let appVersion = DEV_VERSION

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getVersion: () => appVersion
    }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter(),
    net: {
      fetch: async (url: string) => {
        await beforeFetch(url)
        return answer(url)
      },
      // HEAD probes (latest-release redirect, asset readiness) go through net.request.
      request: ({ url, redirect }: { url: string; redirect: string }) => {
        const request = Object.assign(new EventEmitter(), {
          abort: () => {},
          end: () => {
            requested.push(`HEAD ${url}`)
            const reply = answers[url]
            queueMicrotask(() => {
              if (!reply) {
                request.emit('error', new Error('net::ERR_TIMED_OUT'))
              } else if (reply.location && redirect === 'manual') {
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
vi.mock('../../updater/releases/updater-changelog', () => ({ fetchChangelog: async () => null }))

function answer(url: string): Response {
  requested.push(`GET ${url}`)
  const reply = answers[url]
  if (!reply) {
    throw new TypeError('fetch failed')
  }
  return new Response(reply.body ?? '', { status: reply.status })
}

const feedUrls: string[] = []
const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: (options: { url: string }) => feedUrls.push(options.url),
  checkForUpdates: async () => {
    jsUpdater.emit('checking-for-update')
    jsUpdater.emit('update-not-available', { version: appVersion })
  },
  downloadUpdate: async () => []
})

const atom = (...tags: string[]): string =>
  `<feed>${tags
    .map(
      (tag) =>
        `<entry><updated>2026-12-01T00:00:00Z</updated><link rel="alternate" href="${REPO}/releases/tag/${tag}"/></entry>`
    )
    .join('')}</feed>`
const devList = JSON.stringify([
  { tag_name: DEV_TAG, draft: false, prerelease: true, published_at: '2026-12-02T00:00:00Z' },
  { tag_name: 'v1.4.500001', draft: false, prerelease: false, published_at: '2026-12-01T00:00:00Z' }
])

/** GitHub as it stood: the newest release is older than the Dev build, which is the newest dev build. */
function githubWithNewestDevBuildInstalled(): void {
  answers = {
    'https://api.github.com/repos/saltyfireball/orca/releases?per_page=30': {
      status: 200,
      body: devList
    },
    [`${REPO}/releases/download/${DEV_TAG}/latest-mac.yml`]: {
      status: 200,
      body: `version: ${DEV_VERSION}\nfiles: []\n`
    },
    [`${REPO}/releases.atom`]: { status: 200, body: atom('v1.4.500001', 'v1.4.400001') },
    // The latest-release redirect gets no answer: GitHub answering slower than the 5 s timeout.
    [`${REPO}/releases/latest`]: null
  }
}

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
  traceDir = mkdtempSync(join(tmpdir(), 'bad-1854-trace-'))
  tracePath = join(traceDir, 'main.trace.ndjson')
  setActiveSink(createLocalFileSink({ filePath: tracePath, batchWindowMs: 0 }))
  feedUrls.length = 0
  requested.length = 0
  appVersion = DEV_VERSION
  installForkDevUpdateSource(() => ({ forkUpdateChannel: 'dev' }))
  setMainHttpClient({
    request: (options) => net.request(options),
    fetch: async (url: string) => answer(url),
    proxySession: () => null
  })
})

afterEach(() => {
  setActiveSink(null)
  setMainHttpClient(null)
  beforeFetch = () => {}
  rmSync(traceDir, { recursive: true, force: true })
  autoUpdater.removeAllListeners()
  app.removeAllListeners()
  powerMonitor.removeAllListeners()
  jsUpdater.removeAllListeners()
  installForkDevUpdateSource(() => undefined)
})

type TraceBreadcrumb = { name: string; data: Record<string, unknown>; failed: boolean }

function readBreadcrumbs(): TraceBreadcrumb[] {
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
      data: span.attributes['breadcrumb.data'],
      failed: span.exit?._tag !== 'Success'
    }))
}

/** The trace once the sink's async drain has written `name` (or, with no name, after it settles). */
async function traceBreadcrumbs(name?: string): Promise<TraceBreadcrumb[]> {
  await (name
    ? vi.waitFor(() => expect(readBreadcrumbs().map((crumb) => crumb.name)).toContain(name))
    : new Promise((resolve) => setTimeout(resolve, 200)))
  return readBreadcrumbs()
}

// No check starts by itself.
const checkedJustNow = () => Date.now()

async function check(): Promise<UpdaterSetup> {
  const updater = new UpdaterSetup()
  updater.setupAutoUpdater(null, { getLastUpdateCheckAt: checkedJustNow })
  updater.checkForUpdatesFromMenu()
  await vi.waitFor(
    () => expect(['checking', 'idle']).not.toContain(updater.getUpdateStatus().state),
    { timeout: 10_000 }
  )
  return updater
}

it('a Dev build that is the newest dev build checks without an error when GitHub answers slowly', async () => {
  githubWithNewestDevBuildInstalled()
  const updater = await check()
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'not-available' })
  // Nothing newer exists, so no older release was resolved, probed or pinned.
  expect(requested).not.toContain(`HEAD ${REPO}/releases/latest`)
  expect(feedUrls.filter((url) => url.includes('/releases/download/'))).toEqual([])
  expect((await traceBreadcrumbs()).map((crumb) => crumb.name)).not.toContain(
    'updater_check_failed'
  )
})

it('a release build still takes the stable fallback, and its failure is traced with the request that failed', async () => {
  // A release build asks for the latest release first (v1.4.328), gets no answer, and goes on to the
  // feed, which fails (503).
  appVersion = '1.4.500000'
  installForkDevUpdateSource(() => ({ forkUpdateChannel: 'release' }))
  answers = {
    [`${REPO}/releases.atom`]: { status: 503 },
    [`${REPO}/releases/latest`]: null
  }
  const updater = await check()
  expect(updater.getUpdateStatus()).toMatchObject({
    state: 'error',
    messageCode: 'updateServerUnreachable'
  })
  const failed = (await traceBreadcrumbs('updater_check_failed')).filter(
    (crumb) => crumb.name === 'updater_check_failed'
  )
  expect(failed).toHaveLength(1)
  expect(failed[0].failed).toBe(true)
  expect(failed[0].data).toMatchObject({
    message: 'Unable to resolve a ready stable release on GitHub',
    user_initiated: true,
    stage: 'release-feed',
    url: `${REPO}/releases.atom`,
    http_status: 503,
    request_error: null,
    earlier_1: `latest-release ${REPO}/releases/latest: no answer (timeout or network error)`
  })
}, 20_000)

it('a dev list GitHub refuses is traced with its HTTP status, and the release check goes on', async () => {
  githubWithNewestDevBuildInstalled()
  answers['https://api.github.com/repos/saltyfireball/orca/releases?per_page=30'] = { status: 403 }
  const updater = await check()
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'not-available' })
  const crumbs = await traceBreadcrumbs('updater_dev_lookup_failed')
  expect(crumbs.find((crumb) => crumb.name === 'updater_dev_lookup_failed')?.data).toMatchObject({
    stage: 'dev-list',
    url: 'https://api.github.com/repos/saltyfireball/orca/releases?per_page=30',
    http_status: 403
  })
})

it('a dev build found after updates were switched off is not pinned', async () => {
  githubWithNewestDevBuildInstalled()
  appVersion = '1.4.500002-dev.1'
  answers[`${REPO}/releases/download/${DEV_TAG}/app.zip`] = { status: 200 }
  const list = Promise.withResolvers<void>()
  const asked = Promise.withResolvers<void>()
  beforeFetch = (url) => {
    if (!url.includes('api.github.com')) {
      return
    }
    asked.resolve()
    return list.promise
  }
  let mode: 'notify' | 'off' = 'notify'
  const updater = new UpdaterSetup()
  updater.setupAutoUpdater(null, {
    getLastUpdateCheckAt: checkedJustNow,
    getAutomaticUpdateMode: () => mode
  })
  updater.checkForUpdates()
  await asked.promise
  mode = 'off'
  updater.applyAutomaticUpdatesSetting()
  list.resolve()
  await vi.waitFor(() =>
    expect(requested).toContain(`GET ${REPO}/releases/download/${DEV_TAG}/latest-mac.yml`)
  )
  // ast-grep-ignore: test-no-real-time-wait -- a pin would follow the manifest read; nothing signals none.
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(feedUrls.filter((url) => url.includes(DEV_TAG))).toEqual([])
})
