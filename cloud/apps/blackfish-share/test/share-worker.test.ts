// BAD-1890: the share Worker in workerd, with local D1 and R2, through its HTTP API.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { generateKeyPair } from 'jose'
import { startLocalShareWorker } from './local-share-worker.mjs'
import { botArchive, sha256, skillArchive } from './package-archive'

type Worker = Awaited<ReturnType<typeof startLocalShareWorker>>
let worker: Worker

beforeAll(async () => {
  worker = await startLocalShareWorker({ vars: { ARTIFACT_WRITES_PER_HOUR: '6' } })
}, 120_000)

afterAll(async () => {
  await worker?.stop()
})

async function call(
  path: string,
  options: { token?: string; method?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await fetch(`${worker.origin}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...options.headers
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) })
  })
  const text = await response.text()
  let body: unknown = text
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    // an HTML page
  }
  return { status: response.status, body, headers: response.headers }
}

describe('sign-in', () => {
  it('refuses requests without a valid login service access token', async () => {
    expect((await call('/v1/artifacts')).status).toBe(401)
    const wrongAudience = await worker.token('acct_a', {}, { audience: 'orca-relay' })
    expect((await call('/v1/artifacts', { token: wrongAudience })).status).toBe(401)
    const refresh = await worker.token('acct_a', { purpose: 'refresh' })
    expect((await call('/v1/artifacts', { token: refresh })).status).toBe(401)
    const stranger = (await generateKeyPair('ES256')).privateKey
    const forged = await worker.token('acct_a', {}, { key: stranger })
    expect((await call('/v1/artifacts', { token: forged })).status).toBe(401)
    const good = await worker.token('acct_a')
    expect((await call('/v1/artifacts', { token: good })).status).toBe(200)
  })
})

describe('artifacts', () => {
  it('creates once per Idempotency-Key, serves the rendered page, updates with the edit token, and deletes', async () => {
    const owner = await worker.token('acct_owner')
    const other = await worker.token('acct_other')
    const body = { content: '# Weekly notes\n\n<b>bold</b> and *more*', contentType: 'text/markdown', fileName: 'notes.md', title: 'Weekly <notes>' }
    const created = await call('/v1/artifacts', { token: owner, method: 'POST', body, headers: { 'idempotency-key': 'k-1' } })
    expect(created.status).toBe(201)
    expect(created.body.artifact).toMatchObject({ version: 1, title: 'Weekly <notes>', sourceContentType: 'text/markdown', renderedContentType: 'text/html', deletedAt: null })
    expect(created.body.shareUrl).toBe(`${worker.origin}/a/${created.body.artifact.slug}`)
    const replay = await call('/v1/artifacts', { token: owner, method: 'POST', body, headers: { 'idempotency-key': 'k-1' } })
    expect(replay.body).toEqual(created.body)

    const page = await fetch(created.body.shareUrl)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy')).toContain('sandbox')
    const html = await page.text()
    expect(html).toContain('<h1>Weekly notes</h1>')
    expect(html).toContain('<title>Weekly &lt;notes&gt;</title>')

    const slug = created.body.artifact.slug as string
    expect((await call(`/v1/artifacts/${slug}`, { token: owner, method: 'PUT', body, headers: { 'x-orca-edit-token': 'wrong' } })).status).toBe(403)
    expect((await call(`/v1/artifacts/${slug}`, { token: other, method: 'PUT', body, headers: { 'x-orca-edit-token': created.body.editToken } })).status).toBe(404)
    const updated = await call(`/v1/artifacts/${slug}`, {
      token: owner,
      method: 'PUT',
      body: { ...body, content: '<p>second</p>', contentType: 'text/html' },
      headers: { 'x-orca-edit-token': created.body.editToken }
    })
    expect(updated.status).toBe(200)
    expect(updated.body.artifact.sourceContentType).toBe('text/html')
    expect(await (await fetch(created.body.shareUrl)).text()).toBe('<p>second</p>')

    const listed = await call('/v1/artifacts', { token: owner })
    expect(listed.body.artifacts.map((item: any) => item.artifact.slug)).toContain(slug)
    expect((await call('/v1/artifacts', { token: other })).body.artifacts).toEqual([])

    const foreignDelete = await call(`/v1/artifacts/${slug}`, { token: other, method: 'DELETE' })
    expect(foreignDelete).toMatchObject({ status: 404, body: { code: 'artifact_not_found' } })
    expect((await call(`/v1/artifacts/${slug}`, { token: owner, method: 'DELETE' })).status).toBe(204)
    expect((await fetch(created.body.shareUrl)).status).toBe(404)
    expect((await call(`/v1/artifacts/${slug}`, { token: owner, method: 'DELETE' })).body.code).toBe('artifact_not_found')
  })

  it('answers past the hourly budget with the 429 the desktop reads', async () => {
    const token = await worker.token('acct_busy')
    const body = { content: 'x', contentType: 'text/markdown', fileName: 'x.md' }
    for (let index = 0; index < 6; index += 1) {
      expect((await call('/v1/artifacts', { token, method: 'POST', body })).status).toBe(201)
    }
    const limited = await call('/v1/artifacts', { token, method: 'POST', body })
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(limited.body).toMatchObject({ code: 'artifact_rate_limited', scope: 'account', limit: 6, windowSeconds: 3600 })
  })
})

async function publish(token: string, archive: Buffer, releaseNotes = 'First version.') {
  const sha = sha256(archive)
  const begun = await call('/v1/skill-packages/uploads', {
    token,
    method: 'POST',
    body: { expectedArchiveSha256: sha, expectedCompressedBytes: archive.length },
    headers: { 'idempotency-key': sha }
  })
  expect(begun.status).toBe(201)
  const { id, policy } = begun.body.upload
  const form = new FormData()
  for (const [name, value] of Object.entries(policy.fields as Record<string, string>)) {
    form.set(name, value)
  }
  form.set('file', new Blob([archive], { type: 'application/vnd.orca.skill+tar+gzip' }), 'package.tar.gz')
  expect((await fetch(policy.url, { method: 'POST', body: form })).status).toBe(204)
  return call(`/v1/skill-packages/uploads/${id}/finalize`, { token, method: 'POST', body: { releaseNotes }, headers: { 'idempotency-key': id } })
}

describe('skill packages and links', () => {
  it('publishes, shares, installs from the link, and stops the link', async () => {
    const owner = await worker.token('acct_skills')
    const archive = skillArchive({ packageId: 'pkg-notes', versionId: 'v1', name: 'release-notes' })
    const finalized = await publish(owner, archive)
    expect(finalized.status).toBe(200)
    expect(finalized.body.version).toMatchObject({ packageId: 'pkg-notes', versionId: 'v1', name: 'release-notes', archiveSha256: sha256(archive), compressedBytes: archive.length, releaseNotes: 'First version.' })
    expect((await call('/v1/skill-packages/by-name/release-notes', { token: owner })).body).toEqual({ package: { id: 'pkg-notes' } })
    expect((await call('/v1/skill-packages/by-name/missing', { token: owner })).status).toBe(404)

    const shared = await call('/v1/skill-packages/pkg-notes/shares', { token: owner, method: 'POST', body: {}, headers: { 'idempotency-key': 's-1' } })
    expect(shared.status).toBe(201)
    expect(shared.body.share.url).toBe(`${worker.origin}/skills/share/${shared.body.share.id}`)
    const shareId = shared.body.share.id as string

    const resolved = await call(`/v1/skill-shares/${shareId}`)
    expect(resolved.body.share).toMatchObject({ id: shareId, version: { versionId: 'v1' } })
    const granted = await call(`/v1/skill-shares/${shareId}/download-grants`, { method: 'POST', body: { versionId: 'v1' } })
    expect(granted.status).toBe(200)
    const download = await fetch(granted.body.grant.url)
    expect(download.headers.get('content-type')).toBe('application/vnd.orca.skill+tar+gzip')
    expect(Buffer.from(await download.arrayBuffer()).equals(archive)).toBe(true)

    const landing = await fetch(shared.body.share.url)
    expect(await landing.text()).toContain(`orca://skills/share/${shareId}`)
    expect((await call('/v1/skill-shares', { token: owner })).body.shares).toEqual([
      expect.objectContaining({ id: shareId, packageId: 'pkg-notes', name: 'release-notes' })
    ])

    const intruder = await worker.token('acct_intruder')
    expect((await call(`/v1/skill-shares/${shareId}`, { token: intruder, method: 'DELETE' })).status).toBe(404)
    expect((await publish(intruder, skillArchive({ packageId: 'pkg-notes', versionId: 'v9', name: 'stolen' }))).body.code).toBe('skill_package_forbidden')

    expect((await call(`/v1/skill-shares/${shareId}`, { token: owner, method: 'DELETE' })).status).toBe(204)
    expect((await call(`/v1/skill-shares/${shareId}`)).status).toBe(404)
    expect((await fetch(shared.body.share.url)).status).toBe(404)
  })

  it('keeps one live package per name for each account', async () => {
    const owner = await worker.token('acct_names')
    expect((await publish(owner, skillArchive({ packageId: 'pkg-a', versionId: 'v1', name: 'same-name' }))).status).toBe(200)
    const taken = await publish(owner, skillArchive({ packageId: 'pkg-b', versionId: 'v1', name: 'same-name' }))
    expect(taken).toMatchObject({ status: 409, body: { code: 'skill_package_name_taken' } })
    const elsewhere = await worker.token('acct_names_2')
    expect((await publish(elsewhere, skillArchive({ packageId: 'pkg-c', versionId: 'v1', name: 'same-name' }))).status).toBe(200)
  })
})

describe('bot links', () => {
  it('keeps one canonical link, moves it only from the version the owner saw, and names the bot on its page', async () => {
    const owner = await worker.token('acct_bots')
    const first = await publish(owner, botArchive({ packageId: 'BotPkg1', versionId: 'b1', displayName: 'Garden <helper>' }))
    expect(first.status).toBe(200)
    const created = await call('/v1/bot-packages/BotPkg1/shares', { token: owner, method: 'POST', body: { mode: 'canonical', pinnedVersionId: 'b1' }, headers: { 'idempotency-key': 'c-1' } })
    expect(created.body.share).toMatchObject({ pinnedVersionId: 'b1', created: true })
    const again = await call('/v1/bot-packages/BotPkg1/shares', { token: owner, method: 'POST', body: { mode: 'canonical', pinnedVersionId: 'b1' }, headers: { 'idempotency-key': 'c-2' } })
    expect(again.body.share).toMatchObject({ id: created.body.share.id, created: false })
    const shareId = created.body.share.id as string

    await publish(owner, botArchive({ packageId: 'BotPkg1', versionId: 'b2', displayName: 'Garden <helper>' }))
    const stale = await call(`/v1/bot-shares/${shareId}`, { token: owner, method: 'PATCH', body: { pinnedVersionId: 'b2', expectedVersionId: 'b0' } })
    expect(stale.status).toBe(409)
    const moved = await call(`/v1/bot-shares/${shareId}`, { token: owner, method: 'PATCH', body: { pinnedVersionId: 'b2', expectedVersionId: 'b1' } })
    expect(moved.body.share).toMatchObject({ id: shareId, pinnedVersionId: 'b2' })

    expect((await call(`/v1/bot-shares/${shareId}?versionId=b1`)).status).toBe(409)
    const resolved = await call(`/v1/bot-shares/${shareId}?versionId=b2`)
    expect(resolved.body.share.version).toMatchObject({ versionId: 'b2', manifest: { displayName: 'Garden <helper>' }, publisher: { displayName: null } })
    expect((await call(`/v1/bot-shares/${shareId}/download-grants`, { method: 'POST', body: { versionId: 'b1' } })).status).toBe(409)
    expect((await call('/v1/bot-packages/by-name/missing-bot', { token: owner })).body.code).toBe('bot_package_not_found')

    const page = await (await fetch(`${worker.origin}/bots/share/${shareId}`)).text()
    expect(page).toContain('Garden &lt;helper&gt;')
    expect(page).not.toContain('Garden <helper>')

    expect((await call(`/v1/bot-shares/${shareId}`, { token: owner, method: 'DELETE' })).status).toBe(204)
    expect((await call(`/v1/bot-shares/${shareId}`, { token: owner, method: 'DELETE' })).status).toBe(404)
  })
})

describe('feeds', () => {
  it('serves the what-is-new and plugin feeds', async () => {
    for (const path of ['/whats-new/nudge.json', '/whats-new/changelog.json', '/plugins/stats.json', '/plugins/kill-list.json']) {
      const response = await fetch(`${worker.origin}${path}`)
      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type')).toContain('application/json')
      await response.json()
    }
    const killList = await (await fetch(`${worker.origin}/plugins/kill-list.json`)).json()
    expect(killList).toMatchObject({ version: 1, plugins: expect.any(Array) })
  })
})
