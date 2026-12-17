// BAD-1914: with the cloud provider set to Blackfish, the desktop's real kill list service reads the
// real share Worker (cloud/apps/blackfish-share in workerd). A plugin on upstream's list stays
// blocked: the Worker serves upstream's entries, and a fetched list that drops entries the cached
// list had keeps them for 30 days instead of replacing them. Only `electron` and the feeds host
// name are stood in; upstream is a loopback server the test controls.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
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
import { PluginKillListService } from '../../plugins/catalog/plugin-kill-list-service'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { KILL_LIST_DROP_HOLD_MS } from './kill-list-drop-hold'

const BLACKFISH = { forkCloudProvider: 'blackfish', forkCloudDomain: 'example.test' }
const UPSTREAM_KILLED = 'made-up-publisher.leaky-panel'
const CACHED_KILLED = 'made-up-publisher.old-theme'

let upstream: Server
let withUpstream: LocalShareWorker
let upstreamDown: LocalShareWorker
let worker: LocalShareWorker
let dataDir = ''

beforeAll(async () => {
  upstream = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json')
    response.end(
      JSON.stringify({
        version: 1,
        generatedAt: new Date(Date.now() - 60_000).toISOString(),
        plugins: [{ pluginKey: UPSTREAM_KILLED, reason: 'Sends your files away.' }]
      })
    )
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const port = (upstream.address() as AddressInfo).port
  withUpstream = await startLocalShareWorker({
    vars: { UPSTREAM_KILL_LIST_URL: `http://127.0.0.1:${port}/plugins/kill-list.json` }
  })
  upstreamDown = await startLocalShareWorker()
}, 240_000)

afterAll(async () => {
  await withUpstream?.stop()
  await upstreamDown?.stop()
  await new Promise((resolve) => upstream?.close(resolve))
})

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'blackfish-kill-list-'))
  installForkStablyCloudSource(() => BLACKFISH)
  const realFetch = globalThis.fetch
  // The feeds host is feeds.example.test here; send its requests to the chosen local Worker.
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname !== 'feeds.example.test') {
      throw new Error(`unexpected host ${url.hostname}`)
    }
    return realFetch(`${worker.origin}${url.pathname}`, init)
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
  installForkStablyCloudSource(() => undefined)
  rmSync(dataDir, { recursive: true, force: true })
})

/** A list an earlier refresh cached (upstream's, on the orca provider), older than the fork's. */
function cacheUpstreamList(): void {
  writeFileSync(
    join(dataDir, 'plugin-kill-list.json'),
    JSON.stringify({
      version: 1,
      generatedAt: '2026-10-01T00:00:00Z',
      plugins: [{ pluginKey: CACHED_KILLED, reason: 'Runs code it did not declare.' }]
    })
  )
}

describe('the plugin kill list on the Blackfish provider (BAD-1914)', () => {
  it("blocks a plugin on upstream's list, read through Blackfish's feed", async () => {
    worker = withUpstream
    const service = new PluginKillListService({ pluginsDataDir: dataDir })
    await service.refresh()
    expect(service.reason(UPSTREAM_KILLED)).toBe('Sends your files away.')
  })

  it('keeps a cached entry an empty, newer fork list drops, and says so', async () => {
    worker = upstreamDown
    cacheUpstreamList()
    const service = new PluginKillListService({ pluginsDataDir: dataDir })
    const kept = await service.refresh()
    expect(Date.parse(kept.generatedAt)).toBeGreaterThan(Date.parse('2026-10-01T00:00:00Z'))
    expect(service.reason(CACHED_KILLED)).toBe('Runs code it did not declare.')
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(CACHED_KILLED))
    // A restart reads the kept entry from the cache.
    const restarted = new PluginKillListService({ pluginsDataDir: dataDir })
    await restarted.initialize()
    expect(restarted.reason(CACHED_KILLED)).not.toBeNull()
    expect(existsSync(join(dataDir, 'fork-plugin-kill-list-held.json'))).toBe(true)
  })

  it('lets a dropped entry go once the hold has run 30 days', async () => {
    worker = upstreamDown
    cacheUpstreamList()
    const service = new PluginKillListService({ pluginsDataDir: dataDir })
    await service.refresh()
    const since = JSON.parse(readFileSync(join(dataDir, 'fork-plugin-kill-list-held.json'), 'utf8'))
    expect(Object.keys(since)).toEqual([CACHED_KILLED])

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + KILL_LIST_DROP_HOLD_MS / 2)
    await service.refresh()
    expect(service.reason(CACHED_KILLED)).not.toBeNull()

    vi.setSystemTime(Date.parse(since[CACHED_KILLED]) + KILL_LIST_DROP_HOLD_MS + 1)
    await service.refresh()
    expect(service.reason(CACHED_KILLED)).toBeNull()
  })
})
