// The artifact API (/v1/artifacts), the wire contract of src/main/artifacts in the desktop app:
// create (with Idempotency-Key), list, update (owner plus edit token), delete, and the public page.
import { marked } from 'marked'
import type { Account } from './auth'
import { type Env, numberVar } from './env'
import {
  escapeHtml,
  HttpError,
  isRecord,
  json,
  noContent,
  notFound,
  randomId,
  readJsonBody,
  sameDigest,
  sha256Hex
} from './http'
import { onceForKey, takeWrite } from './replay'

/** Mirrors ARTIFACT_MAX_CONTENT_BYTES and ARTIFACT_MAX_REQUEST_BYTES in src/shared/artifacts. */
const MAX_CONTENT_BYTES = 10 * 1024 * 1024
const MAX_REQUEST_BYTES = 11 * 1024 * 1024
const PAGE_SIZE = 50
const SLUG_PATTERN = /^[A-Za-z0-9_-]{8,64}$/

type ArtifactRow = {
  slug: string
  owner: string
  title: string | null
  original_file_name: string | null
  source_content_type: string
  byte_size: number
  edit_token_hash: string
  created_at: string
  updated_at: string
  expires_at: string
  deleted_at: string | null
}

type WriteBody = {
  content: string
  contentType: 'text/html' | 'text/markdown'
  fileName: string
  title: string | null
}

function pageKey(slug: string): string {
  return `artifacts/${slug}/page.html`
}

export function artifactShareUrl(env: Env, slug: string): string {
  return `${env.PUBLIC_ORIGIN}/a/${slug}`
}

function metadata(row: ArtifactRow) {
  return {
    version: 1 as const,
    slug: row.slug,
    title: row.title,
    originalFileName: row.original_file_name,
    sourceContentType: row.source_content_type,
    renderedContentType: 'text/html' as const,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
    byteSize: row.byte_size,
    deletedAt: row.deleted_at
  }
}

function listItem(env: Env, row: ArtifactRow) {
  return { artifact: metadata(row), shareUrl: artifactShareUrl(env, row.slug) }
}

function invalid(message: string): HttpError {
  return new HttpError(400, 'artifact_invalid', message)
}

function parseWriteBody(value: unknown): WriteBody {
  if (!isRecord(value)) {
    throw invalid('The artifact body must be an object.')
  }
  const { content, contentType, fileName, title } = value
  if (typeof content !== 'string') {
    throw invalid('content must be a string.')
  }
  if (new TextEncoder().encode(content).byteLength > MAX_CONTENT_BYTES) {
    throw new HttpError(413, 'artifact_too_large', 'The artifact is larger than 10 MiB.')
  }
  if (contentType !== 'text/html' && contentType !== 'text/markdown') {
    throw invalid('contentType must be text/html or text/markdown.')
  }
  if (typeof fileName !== 'string' || !fileName.trim() || fileName.length > 255) {
    throw invalid('fileName must be a name of 1 to 255 characters.')
  }
  if (title !== undefined && (typeof title !== 'string' || title.length > 300)) {
    throw invalid('title must be a string of at most 300 characters.')
  }
  return {
    content,
    contentType,
    fileName: fileName.trim(),
    title: typeof title === 'string' && title.trim() ? title.trim() : null
  }
}

/** The page a link serves. Markdown is rendered here; HTML is served as the author wrote it. */
export async function renderArtifactPage(body: WriteBody): Promise<string> {
  if (body.contentType === 'text/html') {
    return body.content
  }
  const title = escapeHtml(body.title ?? body.fileName)
  const rendered = await marked.parse(body.content, { gfm: true })
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body{font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#1f2328}
pre{background:#f6f8fa;padding:1rem;overflow:auto;border-radius:6px}code{font-family:ui-monospace,Menlo,monospace}
table{border-collapse:collapse}td,th{border:1px solid #d0d7de;padding:4px 8px}img{max-width:100%}
@media (prefers-color-scheme:dark){body{background:#0d1117;color:#e6edf3}pre{background:#161b22}td,th{border-color:#30363d}a{color:#58a6ff}}
</style></head><body>
${rendered}
</body></html>`
}

function expiryFrom(env: Env, now: Date): string {
  const days = numberVar(env.ARTIFACT_TTL_DAYS, 30)
  return new Date(now.getTime() + days * 86_400_000).toISOString()
}

async function liveArtifact(env: Env, slug: string, owner: string): Promise<ArtifactRow> {
  if (!SLUG_PATTERN.test(slug)) {
    throw notFound('artifact_not_found', 'No artifact has this id.')
  }
  const row = await env.DB.prepare('SELECT * FROM artifacts WHERE slug = ?1')
    .bind(slug)
    .first<ArtifactRow>()
  // Another account's artifact answers as missing, so ids cannot be probed.
  if (!row || row.owner !== owner || row.deleted_at || row.expires_at <= new Date().toISOString()) {
    throw notFound('artifact_not_found', 'No artifact has this id.')
  }
  return row
}

async function create(request: Request, env: Env, account: Account): Promise<Response> {
  const body = parseWriteBody(await readJsonBody(request, MAX_REQUEST_BYTES))
  return onceForKey(env, account.id, 'artifact-create', request.headers.get('idempotency-key'), async () => {
    await takeWrite(env, account.id, 'artifact-write', numberVar(env.ARTIFACT_WRITES_PER_HOUR, 120))
    const now = new Date()
    const slug = randomId(12)
    const editToken = randomId(32)
    const page = await renderArtifactPage(body)
    await env.BLOBS.put(pageKey(slug), page, {
      httpMetadata: { contentType: 'text/html; charset=utf-8' }
    })
    const row: ArtifactRow = {
      slug,
      owner: account.id,
      title: body.title,
      original_file_name: body.fileName,
      source_content_type: body.contentType,
      byte_size: new TextEncoder().encode(body.content).byteLength,
      edit_token_hash: await sha256Hex(editToken),
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
      expires_at: expiryFrom(env, now),
      deleted_at: null
    }
    await env.DB.prepare(
      `INSERT INTO artifacts (slug, owner, title, original_file_name, source_content_type, byte_size,
        edit_token_hash, created_at, updated_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`
    )
      .bind(
        row.slug,
        row.owner,
        row.title,
        row.original_file_name,
        row.source_content_type,
        row.byte_size,
        row.edit_token_hash,
        row.created_at,
        row.updated_at,
        row.expires_at
      )
      .run()
    return { status: 201, body: { ...listItem(env, row), editToken } }
  })
}

async function update(request: Request, env: Env, account: Account, slug: string): Promise<Response> {
  const row = await liveArtifact(env, slug, account.id)
  const editToken = request.headers.get('x-orca-edit-token') ?? ''
  if (!sameDigest(await sha256Hex(editToken), row.edit_token_hash)) {
    throw new HttpError(403, 'artifact_edit_token_invalid', 'The edit token does not match.')
  }
  const body = parseWriteBody(await readJsonBody(request, MAX_REQUEST_BYTES))
  await takeWrite(env, account.id, 'artifact-write', numberVar(env.ARTIFACT_WRITES_PER_HOUR, 120))
  const now = new Date()
  await env.BLOBS.put(pageKey(slug), await renderArtifactPage(body), {
    httpMetadata: { contentType: 'text/html; charset=utf-8' }
  })
  const next: ArtifactRow = {
    ...row,
    title: body.title,
    original_file_name: body.fileName,
    source_content_type: body.contentType,
    byte_size: new TextEncoder().encode(body.content).byteLength,
    updated_at: now.toISOString(),
    expires_at: expiryFrom(env, now)
  }
  await env.DB.prepare(
    `UPDATE artifacts SET title = ?2, original_file_name = ?3, source_content_type = ?4, byte_size = ?5,
      updated_at = ?6, expires_at = ?7 WHERE slug = ?1`
  )
    .bind(
      slug,
      next.title,
      next.original_file_name,
      next.source_content_type,
      next.byte_size,
      next.updated_at,
      next.expires_at
    )
    .run()
  return json(listItem(env, next))
}

async function remove(env: Env, account: Account, slug: string): Promise<Response> {
  await liveArtifact(env, slug, account.id)
  await env.DB.prepare('UPDATE artifacts SET deleted_at = ?2 WHERE slug = ?1')
    .bind(slug, new Date().toISOString())
    .run()
  await env.BLOBS.delete(pageKey(slug))
  return noContent()
}

function decodeCursor(cursor: string | null): { createdAt: string; slug: string } | null {
  if (!cursor) {
    return null
  }
  try {
    const [createdAt, slug] = JSON.parse(atob(cursor)) as [unknown, unknown]
    if (typeof createdAt === 'string' && typeof slug === 'string') {
      return { createdAt, slug }
    }
  } catch {
    // fall through
  }
  throw new HttpError(400, 'invalid_cursor', 'The cursor is not valid.')
}

async function list(request: Request, env: Env, account: Account): Promise<Response> {
  const cursor = decodeCursor(new URL(request.url).searchParams.get('cursor'))
  const now = new Date().toISOString()
  const rows = await env.DB.prepare(
    `SELECT * FROM artifacts WHERE owner = ?1 AND deleted_at IS NULL AND expires_at > ?2
       AND (?3 IS NULL OR created_at < ?3 OR (created_at = ?3 AND slug < ?4))
     ORDER BY created_at DESC, slug DESC LIMIT ?5`
  )
    .bind(account.id, now, cursor?.createdAt ?? null, cursor?.slug ?? '', PAGE_SIZE + 1)
    .all<ArtifactRow>()
  const page = rows.results.slice(0, PAGE_SIZE)
  const last = page.at(-1)
  return json({
    artifacts: page.map((row) => listItem(env, row)),
    ...(rows.results.length > PAGE_SIZE && last
      ? { nextCursor: btoa(JSON.stringify([last.created_at, last.slug])) }
      : {})
  })
}

/** Routes under /v1/artifacts; null when the path is not one of them. */
export function artifactRoute(
  request: Request,
  env: Env,
  path: string,
  account: () => Promise<Account>
): Promise<Response> | null {
  if (path === '/v1/artifacts') {
    if (request.method === 'GET') {
      return account().then((who) => list(request, env, who))
    }
    if (request.method === 'POST') {
      return account().then((who) => create(request, env, who))
    }
    return null
  }
  const match = /^\/v1\/artifacts\/([^/]+)$/.exec(path)
  if (!match) {
    return null
  }
  const slug = decodeURIComponent(match[1])
  if (request.method === 'PUT') {
    return account().then((who) => update(request, env, who, slug))
  }
  if (request.method === 'DELETE') {
    return account().then((who) => remove(env, who, slug))
  }
  return null
}

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  // The author's page runs in an opaque origin: no cookies, storage or same-origin calls to this host.
  'content-security-policy': 'sandbox allow-scripts allow-popups allow-forms allow-modals allow-downloads',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'cache-control': 'public, max-age=60'
}

/** GET /a/<slug>: the shared page, or a plain 404 once it is deleted or expired. */
export async function artifactPage(env: Env, slug: string): Promise<Response> {
  const gone = () =>
    new Response('<!doctype html><title>Not found</title><p>This shared page does not exist or has expired.</p>', {
      status: 404,
      headers: { ...PAGE_HEADERS, 'cache-control': 'no-store' }
    })
  if (!SLUG_PATTERN.test(slug)) {
    return gone()
  }
  const row = await env.DB.prepare(
    'SELECT expires_at, deleted_at FROM artifacts WHERE slug = ?1'
  )
    .bind(slug)
    .first<{ expires_at: string; deleted_at: string | null }>()
  if (!row || row.deleted_at || row.expires_at <= new Date().toISOString()) {
    return gone()
  }
  const object = await env.BLOBS.get(pageKey(slug))
  if (!object) {
    return gone()
  }
  return new Response(object.body, { headers: PAGE_HEADERS })
}

/** Cron: drop expired artifacts' pages and mark them deleted. */
export async function purgeExpiredArtifacts(env: Env, now = new Date()): Promise<number> {
  const rows = await env.DB.prepare(
    'SELECT slug FROM artifacts WHERE deleted_at IS NULL AND expires_at <= ?1 LIMIT 500'
  )
    .bind(now.toISOString())
    .all<{ slug: string }>()
  for (const { slug } of rows.results) {
    await env.BLOBS.delete(pageKey(slug))
    await env.DB.prepare('UPDATE artifacts SET deleted_at = ?2 WHERE slug = ?1')
      .bind(slug, now.toISOString())
      .run()
  }
  return rows.results.length
}
