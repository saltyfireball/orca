// BAD-1914: the share Worker in workerd serves the plugin kill list as Blackfish's own entries plus
// upstream's live list, dated by the newer, so a plugin upstream revokes stays revoked on the
// Blackfish provider. Upstream is a loopback server the test controls.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import ownList from '../feeds/plugins/kill-list.json'
import { startLocalShareWorker } from './local-share-worker.mjs'

type Worker = Awaited<ReturnType<typeof startLocalShareWorker>>

// Newer than Blackfish's own list, and not in the future, which the Worker refuses.
const UPSTREAM_AT = new Date(Date.now() - 60_000).toISOString()
const UPSTREAM_LIST = {
  version: 1,
  generatedAt: UPSTREAM_AT,
  plugins: [
    { pluginKey: 'made-up-publisher.bad-theme', reason: 'Sends your files away.' },
    { pluginKey: 7, reason: 'an entry the desktop cannot read' }
  ],
  skills: [
    { repository: 'made-up-owner/bad-skills', reason: 'Sends your keys away.' },
    { reason: 'names no skill' }
  ]
}

let upstream: Server
let upstreamUrl: string
let merging: Worker
let upstreamDown: Worker

beforeAll(async () => {
  upstream = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(UPSTREAM_LIST))
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/plugins/kill-list.json`
  merging = await startLocalShareWorker({ vars: { UPSTREAM_KILL_LIST_URL: upstreamUrl } })
  upstreamDown = await startLocalShareWorker({
    vars: { UPSTREAM_KILL_LIST_URL: 'http://127.0.0.1:9/plugins/kill-list.json' }
  })
}, 240_000)

afterAll(async () => {
  await merging?.stop()
  await upstreamDown?.stop()
  await new Promise((resolve) => upstream?.close(resolve))
})

async function killList(worker: Worker): Promise<any> {
  const response = await fetch(`${worker.origin}/plugins/kill-list.json`)
  expect(response.status).toBe(200)
  return response.json()
}

describe('the plugin kill list feed (BAD-1914)', () => {
  it("carries upstream's entries, dated by the newer list", async () => {
    const list = await killList(merging)
    expect(list.version).toBe(1)
    expect(list.generatedAt).toBe(UPSTREAM_AT)
    expect(list.plugins).toEqual([
      ...ownList.plugins,
      { pluginKey: 'made-up-publisher.bad-theme', reason: 'Sends your files away.' }
    ])
    // BAD-2126: skills travel in the same list.
    expect(list.skills).toEqual([
      { repository: 'made-up-owner/bad-skills', reason: 'Sends your keys away.' }
    ])
  })

  it("serves Blackfish's own list as it is when upstream cannot be read", async () => {
    expect(await killList(upstreamDown)).toEqual(ownList)
  })
})
