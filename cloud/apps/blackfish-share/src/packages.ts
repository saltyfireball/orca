// Skill and bot packages and their share links: the routes src/main/skills/cloud and
// src/main/bots/sharing/bot-share-client.ts call. A package belongs to the account that first
// published it; a link is public to read and install, and only its owner can move or stop it.
import type { Account } from './auth'
import type { Env } from './env'
import {
  HttpError,
  ID_PATTERN,
  isRecord,
  json,
  noContent,
  notFound,
  randomId,
  readJsonBody,
  requireId,
  SHA256_PATTERN,
  sameDigest,
  sha256Hex
} from './http'
import { MANIFEST_PATHS, type PackageKind, versionIdentity } from './manifest'
import { onceForKey } from './replay'
import { readArchiveManifest } from './tar'

/** SKILL_PACKAGE_MAX_COMPRESSED_BYTES in src/shared/skills/packages. */
const MAX_COMPRESSED_BYTES = 40 * 1024 * 1024
export const SKILL_PACKAGE_CONTENT_TYPE = 'application/vnd.orca.skill+tar+gzip'
const UPLOAD_LIFETIME_MS = 24 * 60 * 60_000
const GRANT_LIFETIME_MS = 10 * 60_000
const SMALL_BODY = 64 * 1024

type PackageRow = {
  id: string
  owner: string
  kind: PackageKind
  name: string
  description: string
  created_at: string
  deleted_at: string | null
}

type VersionRow = {
  package_id: string
  version_id: string
  name: string
  description: string
  package_digest: string
  archive_sha256: string
  compressed_bytes: number
  release_notes: string
  manifest: string
  blob_key: string
  created_at: string
  published_at: string
}

type ShareRow = {
  id: string
  package_id: string
  owner: string
  kind: PackageKind
  pinned_version_id: string | null
  canonical: number
  created_at: string
  expires_at: string | null
  revoked_at: string | null
}

type UploadRow = {
  id: string
  owner: string
  token_hash: string
  expected_sha256: string
  expected_bytes: number
  created_at: string
  expires_at: string
  received_at: string | null
  package_id: string | null
  version_id: string | null
}

function versionView(row: VersionRow) {
  return {
    packageId: row.package_id,
    versionId: row.version_id,
    name: row.name,
    description: row.description,
    packageDigest: row.package_digest,
    archiveSha256: row.archive_sha256,
    compressedBytes: row.compressed_bytes,
    createdAt: row.created_at,
    releaseNotes: row.release_notes,
    manifest: JSON.parse(row.manifest) as unknown
  }
}

function shareUrl(env: Env, share: Pick<ShareRow, 'id' | 'kind'>): string {
  return `${env.PUBLIC_ORIGIN}/${share.kind === 'bot' ? 'bots' : 'skills'}/share/${share.id}`
}

async function ownedPackage(env: Env, owner: string, packageId: string): Promise<PackageRow> {
  requireId(packageId)
  const row = await env.DB.prepare('SELECT * FROM packages WHERE id = ?1')
    .bind(packageId)
    .first<PackageRow>()
  if (!row || row.owner !== owner || row.deleted_at) {
    throw notFound('skill_package_not_found', 'No package has this id.')
  }
  return row
}

async function versionOf(env: Env, packageId: string, versionId: string): Promise<VersionRow | null> {
  return env.DB.prepare('SELECT * FROM versions WHERE package_id = ?1 AND version_id = ?2')
    .bind(packageId, versionId)
    .first<VersionRow>()
}

async function newestVersion(env: Env, packageId: string): Promise<VersionRow | null> {
  return env.DB.prepare(
    'SELECT * FROM versions WHERE package_id = ?1 ORDER BY published_at DESC, version_id DESC LIMIT 1'
  )
    .bind(packageId)
    .first<VersionRow>()
}

// ---- uploads -------------------------------------------------------------------------------

async function beginUpload(request: Request, env: Env, account: Account): Promise<Response> {
  const body = await readJsonBody(request, SMALL_BODY)
  const sha = isRecord(body) ? body.expectedArchiveSha256 : undefined
  const bytes = isRecord(body) ? body.expectedCompressedBytes : undefined
  if (typeof sha !== 'string' || !SHA256_PATTERN.test(sha)) {
    throw new HttpError(400, 'skill_upload_invalid', 'expectedArchiveSha256 must be a sha256.')
  }
  if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes <= 0) {
    throw new HttpError(400, 'skill_upload_invalid', 'expectedCompressedBytes must be a size.')
  }
  if (bytes > MAX_COMPRESSED_BYTES) {
    throw new HttpError(413, 'skill_package_compressed_size_limit', 'The package is over 40 MiB.')
  }
  return onceForKey(env, account.id, 'skill-upload', request.headers.get('idempotency-key'), async () => {
    const id = crypto.randomUUID()
    const token = randomId(32)
    const now = new Date()
    const expiresAt = new Date(now.getTime() + UPLOAD_LIFETIME_MS).toISOString()
    await env.DB.prepare(
      `INSERT INTO uploads (id, owner, token_hash, expected_sha256, expected_bytes, created_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
    )
      .bind(id, account.id, await sha256Hex(token), sha, bytes, now.toISOString(), expiresAt)
      .run()
    return {
      status: 201,
      body: {
        upload: {
          id,
          policy: { url: `${env.PUBLIC_ORIGIN}/v1/uploads/${id}`, fields: { token }, expiresAt }
        }
      }
    }
  })
}

/** The signed-policy POST: multipart with `token` and `file`. Checked against what was declared. */
async function receiveUpload(request: Request, env: Env, uploadId: string): Promise<Response> {
  requireId(uploadId)
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > MAX_COMPRESSED_BYTES + SMALL_BODY) {
    throw new HttpError(413, 'skill_package_compressed_size_limit', 'The package is over 40 MiB.')
  }
  const upload = await env.DB.prepare('SELECT * FROM uploads WHERE id = ?1')
    .bind(uploadId)
    .first<UploadRow>()
  let form: FormData
  try {
    form = await request.formData()
  } catch {
    throw new HttpError(400, 'skill_upload_invalid', 'The upload is not multipart form data.')
  }
  const token = form.get('token')
  if (
    !upload ||
    typeof token !== 'string' ||
    !sameDigest(await sha256Hex(token), upload.token_hash) ||
    upload.expires_at <= new Date().toISOString()
  ) {
    throw new HttpError(403, 'skill_upload_forbidden', 'The upload policy is not valid.')
  }
  if (upload.version_id) {
    return noContent() // already published: a retried upload changes nothing
  }
  const file = form.get('file')
  if (!file || typeof file === 'string') {
    throw new HttpError(400, 'skill_upload_invalid', 'The upload has no file.')
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.byteLength !== upload.expected_bytes || (await sha256Hex(bytes)) !== upload.expected_sha256) {
    throw new HttpError(400, 'skill_upload_mismatch', 'The file is not the one declared.')
  }
  await env.BLOBS.put(`uploads/${uploadId}`, bytes, {
    httpMetadata: { contentType: SKILL_PACKAGE_CONTENT_TYPE }
  })
  await env.DB.prepare('UPDATE uploads SET received_at = ?2 WHERE id = ?1')
    .bind(uploadId, new Date().toISOString())
    .run()
  return noContent()
}

async function finalizeUpload(
  request: Request,
  env: Env,
  account: Account,
  uploadId: string
): Promise<Response> {
  requireId(uploadId)
  const body = await readJsonBody(request, SMALL_BODY)
  const notes = isRecord(body) && typeof body.releaseNotes === 'string' ? body.releaseNotes : ''
  const upload = await env.DB.prepare('SELECT * FROM uploads WHERE id = ?1')
    .bind(uploadId)
    .first<UploadRow>()
  if (!upload || upload.owner !== account.id) {
    throw notFound('skill_upload_not_found', 'No upload has this id.')
  }
  if (upload.package_id && upload.version_id) {
    const done = await versionOf(env, upload.package_id, upload.version_id)
    if (done) {
      return json({ version: versionView(done) })
    }
  }
  if (!upload.received_at) {
    throw new HttpError(409, 'skill_upload_incomplete', 'The package was not uploaded yet.')
  }
  const blobKey = `uploads/${uploadId}`
  const object = await env.BLOBS.get(blobKey)
  if (!object) {
    throw new HttpError(409, 'skill_upload_incomplete', 'The package was not uploaded yet.')
  }
  let found: { path: string; manifest: unknown }
  try {
    found = await readArchiveManifest(object.body, Object.values(MANIFEST_PATHS))
  } catch (error) {
    if (error instanceof HttpError) {
      throw error
    }
    throw new HttpError(422, 'skill_package_manifest_invalid', 'The package has no readable manifest.')
  }
  const identity = versionIdentity(found.path, found.manifest)
  const now = new Date().toISOString()
  const existing = await env.DB.prepare('SELECT * FROM packages WHERE id = ?1')
    .bind(identity.packageId)
    .first<PackageRow>()
  if (existing && existing.owner !== account.id) {
    throw new HttpError(403, 'skill_package_forbidden', 'This package belongs to another account.')
  }
  if (existing?.deleted_at) {
    throw new HttpError(409, 'skill_package_deleted', 'This package was deleted.')
  }
  if (existing && existing.kind !== identity.kind) {
    throw new HttpError(409, 'skill_package_kind_mismatch', 'This package is a different kind.')
  }
  const sameName = await env.DB.prepare(
    'SELECT id FROM packages WHERE owner = ?1 AND name = ?2 AND deleted_at IS NULL'
  )
    .bind(account.id, identity.name)
    .first<{ id: string }>()
  if (sameName && sameName.id !== identity.packageId) {
    throw new HttpError(409, 'skill_package_name_taken', 'Another package already has this name.')
  }
  const already = await versionOf(env, identity.packageId, identity.versionId)
  if (already && already.archive_sha256 !== upload.expected_sha256) {
    throw new HttpError(409, 'skill_package_version_conflict', 'This version id is already taken.')
  }
  if (!already) {
    const statements = [
      existing
        ? env.DB.prepare('UPDATE packages SET name = ?2, description = ?3 WHERE id = ?1').bind(
            identity.packageId,
            identity.name,
            identity.description
          )
        : env.DB.prepare(
            `INSERT INTO packages (id, owner, kind, name, description, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
          ).bind(identity.packageId, account.id, identity.kind, identity.name, identity.description, now),
      env.DB.prepare(
        `INSERT INTO versions (package_id, version_id, name, description, package_digest, archive_sha256,
          compressed_bytes, release_notes, manifest, blob_key, created_at, published_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`
      ).bind(
        identity.packageId,
        identity.versionId,
        identity.name,
        identity.description,
        identity.packageDigest,
        upload.expected_sha256,
        upload.expected_bytes,
        notes.slice(0, 10_000),
        JSON.stringify(identity.manifest),
        blobKey,
        identity.createdAt,
        now
      ),
      env.DB.prepare('UPDATE uploads SET package_id = ?2, version_id = ?3 WHERE id = ?1').bind(
        uploadId,
        identity.packageId,
        identity.versionId
      )
    ]
    await env.DB.batch(statements)
  }
  const version = await versionOf(env, identity.packageId, identity.versionId)
  return json({ version: versionView(version as VersionRow) })
}

// ---- packages ------------------------------------------------------------------------------

async function packageByName(env: Env, account: Account, kind: PackageKind, name: string): Promise<Response> {
  const row = await env.DB.prepare(
    'SELECT id, kind FROM packages WHERE owner = ?1 AND name = ?2 AND deleted_at IS NULL'
  )
    .bind(account.id, name)
    .first<{ id: string; kind: PackageKind }>()
  if (!row || row.kind !== kind) {
    throw notFound(kind === 'bot' ? 'bot_package_not_found' : 'skill_package_not_found', 'No package has this name.')
  }
  return json({ package: { id: row.id } })
}

async function liveShares(env: Env, packageId: string): Promise<ShareRow[]> {
  const rows = await env.DB.prepare(
    'SELECT * FROM shares WHERE package_id = ?1 AND revoked_at IS NULL ORDER BY created_at DESC'
  )
    .bind(packageId)
    .all<ShareRow>()
  return rows.results
}

async function packageDetails(env: Env, account: Account, packageId: string): Promise<Response> {
  const row = await ownedPackage(env, account.id, packageId)
  const versions = await env.DB.prepare(
    'SELECT * FROM versions WHERE package_id = ?1 ORDER BY published_at DESC, version_id DESC'
  )
    .bind(packageId)
    .all<VersionRow>()
  const shares = await liveShares(env, packageId)
  return json({
    package: {
      id: row.id,
      name: row.name,
      description: row.description,
      createdAt: row.created_at,
      canManage: true,
      versions: versions.results.map(versionView),
      management: {
        shares: shares.map((share) => ({
          id: share.id,
          url: shareUrl(env, share),
          ...(share.pinned_version_id ? { pinnedVersionId: share.pinned_version_id } : {}),
          createdAt: share.created_at,
          ...(share.expires_at ? { expiresAt: share.expires_at } : {})
        }))
      }
    }
  })
}

async function deletePackage(env: Env, account: Account, packageId: string): Promise<Response> {
  await ownedPackage(env, account.id, packageId)
  const now = new Date().toISOString()
  const blobs = await env.DB.prepare('SELECT blob_key FROM versions WHERE package_id = ?1')
    .bind(packageId)
    .all<{ blob_key: string }>()
  await env.DB.batch([
    env.DB.prepare('UPDATE packages SET deleted_at = ?2 WHERE id = ?1').bind(packageId, now),
    env.DB.prepare('UPDATE shares SET revoked_at = ?2 WHERE package_id = ?1 AND revoked_at IS NULL').bind(
      packageId,
      now
    ),
    env.DB.prepare('DELETE FROM grants WHERE package_id = ?1').bind(packageId)
  ])
  if (blobs.results.length > 0) {
    await env.BLOBS.delete(blobs.results.map((blob) => blob.blob_key))
  }
  return noContent()
}

// ---- grants --------------------------------------------------------------------------------

async function grantFor(env: Env, version: VersionRow) {
  const id = randomId(32)
  const expiresAt = new Date(Date.now() + GRANT_LIFETIME_MS).toISOString()
  await env.DB.prepare('INSERT INTO grants (id, package_id, version_id, expires_at) VALUES (?1, ?2, ?3, ?4)')
    .bind(id, version.package_id, version.version_id, expiresAt)
    .run()
  return { url: `${env.PUBLIC_ORIGIN}/v1/downloads/${id}`, expiresAt }
}

async function ownerVersionGrant(
  env: Env,
  account: Account,
  packageId: string,
  versionId: string
): Promise<Response> {
  await ownedPackage(env, account.id, packageId)
  const version = await versionOf(env, packageId, requireId(versionId))
  if (!version) {
    throw notFound('skill_package_version_not_found', 'No version has this id.')
  }
  return json({ grant: await grantFor(env, version), version: versionView(version) })
}

/** GET /v1/downloads/<grant>: the archive bytes, while the grant lasts. */
export async function download(env: Env, grantId: string): Promise<Response> {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(grantId)) {
    throw notFound('skill_download_not_found')
  }
  const grant = await env.DB.prepare('SELECT * FROM grants WHERE id = ?1')
    .bind(grantId)
    .first<{ package_id: string; version_id: string; expires_at: string }>()
  if (!grant || grant.expires_at <= new Date().toISOString()) {
    throw notFound('skill_download_not_found', 'This download has expired.')
  }
  const version = await versionOf(env, grant.package_id, grant.version_id)
  const object = version ? await env.BLOBS.get(version.blob_key) : null
  if (!version || !object) {
    throw notFound('skill_download_not_found')
  }
  return new Response(object.body, {
    headers: {
      'content-type': SKILL_PACKAGE_CONTENT_TYPE,
      'content-length': String(object.size),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    }
  })
}

// ---- shares --------------------------------------------------------------------------------

/** A link anyone holding its id may read: live, not expired, its package not deleted. */
async function liveShare(env: Env, shareId: string, kind: PackageKind): Promise<{ share: ShareRow; pkg: PackageRow }> {
  const code = kind === 'bot' ? 'bot_share_not_found' : 'skill_share_not_found'
  if (!ID_PATTERN.test(shareId)) {
    throw notFound(code, 'No link has this id.')
  }
  const share = await env.DB.prepare('SELECT * FROM shares WHERE id = ?1').bind(shareId).first<ShareRow>()
  const pkg = share
    ? await env.DB.prepare('SELECT * FROM packages WHERE id = ?1').bind(share.package_id).first<PackageRow>()
    : null
  if (
    !share ||
    !pkg ||
    share.kind !== kind ||
    share.revoked_at ||
    pkg.deleted_at ||
    (share.expires_at && share.expires_at <= new Date().toISOString())
  ) {
    throw notFound(code, 'This link was stopped or does not exist.')
  }
  return { share, pkg }
}

async function servedVersion(env: Env, share: ShareRow): Promise<VersionRow> {
  const version = share.pinned_version_id
    ? await versionOf(env, share.package_id, share.pinned_version_id)
    : await newestVersion(env, share.package_id)
  if (!version) {
    throw notFound(share.kind === 'bot' ? 'bot_share_not_found' : 'skill_share_not_found')
  }
  return version
}

async function publisherOf(env: Env, owner: string): Promise<{ displayName: string | null }> {
  const row = await env.DB.prepare('SELECT display_name FROM accounts WHERE id = ?1')
    .bind(owner)
    .first<{ display_name: string | null }>()
  return { displayName: row?.display_name ?? null }
}

async function botVersionView(env: Env, share: ShareRow, version: VersionRow) {
  return {
    ...versionView(version),
    publisher: await publisherOf(env, share.owner),
    publishedAt: version.published_at
  }
}

function movedUnless(share: ShareRow, version: VersionRow, asked: unknown): void {
  if (asked !== undefined && asked !== null && asked !== version.version_id) {
    throw new HttpError(
      409,
      share.kind === 'bot' ? 'bot_share_moved' : 'skill_share_moved',
      'The link now serves a different version.'
    )
  }
}

async function createSkillShare(request: Request, env: Env, account: Account, packageId: string): Promise<Response> {
  const pkg = await ownedPackage(env, account.id, packageId)
  const body = await readJsonBody(request, SMALL_BODY)
  const pinned = isRecord(body) && typeof body.pinnedVersionId === 'string' ? body.pinnedVersionId : null
  if (pinned && !(await versionOf(env, packageId, requireId(pinned)))) {
    throw notFound('skill_package_version_not_found', 'No version has this id.')
  }
  return onceForKey(env, account.id, `skill-share:${packageId}`, request.headers.get('idempotency-key'), async () => {
    const share: ShareRow = {
      id: randomId(12),
      package_id: packageId,
      owner: account.id,
      kind: pkg.kind,
      pinned_version_id: pinned,
      canonical: 0,
      created_at: new Date().toISOString(),
      expires_at: null,
      revoked_at: null
    }
    await insertShare(env, share)
    return { status: 201, body: { share: { id: share.id, url: shareUrl(env, share) } } }
  })
}

async function insertShare(env: Env, share: ShareRow): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO shares (id, package_id, owner, kind, pinned_version_id, canonical, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
  )
    .bind(share.id, share.package_id, share.owner, share.kind, share.pinned_version_id, share.canonical, share.created_at)
    .run()
}

async function canonicalBotShare(request: Request, env: Env, account: Account, packageId: string): Promise<Response> {
  const pkg = await ownedPackage(env, account.id, packageId)
  if (pkg.kind !== 'bot') {
    throw notFound('bot_package_not_found', 'No bot package has this id.')
  }
  const body = await readJsonBody(request, SMALL_BODY)
  const pinned = isRecord(body) && typeof body.pinnedVersionId === 'string' ? body.pinnedVersionId : ''
  if (!(await versionOf(env, packageId, requireId(pinned)))) {
    throw notFound('bot_package_version_not_found', 'No version has this id.')
  }
  return onceForKey(env, account.id, `bot-share:${packageId}`, request.headers.get('idempotency-key'), async () => {
    const current = await env.DB.prepare(
      'SELECT * FROM shares WHERE package_id = ?1 AND canonical = 1 AND revoked_at IS NULL'
    )
      .bind(packageId)
      .first<ShareRow>()
    if (current) {
      await env.DB.prepare('UPDATE shares SET pinned_version_id = ?2 WHERE id = ?1').bind(current.id, pinned).run()
      return {
        status: 200,
        body: { share: { id: current.id, url: shareUrl(env, current), pinnedVersionId: pinned, created: false } }
      }
    }
    const share: ShareRow = {
      id: randomId(12),
      package_id: packageId,
      owner: account.id,
      kind: 'bot',
      pinned_version_id: pinned,
      canonical: 1,
      created_at: new Date().toISOString(),
      expires_at: null,
      revoked_at: null
    }
    await insertShare(env, share)
    return {
      status: 201,
      body: { share: { id: share.id, url: shareUrl(env, share), pinnedVersionId: pinned, created: true } }
    }
  })
}

async function ownedShare(env: Env, account: Account, shareId: string, kind: PackageKind): Promise<ShareRow> {
  const { share } = await liveShare(env, shareId, kind)
  if (share.owner !== account.id) {
    throw notFound(kind === 'bot' ? 'bot_share_not_found' : 'skill_share_not_found', 'No link has this id.')
  }
  return share
}

async function repointBotShare(request: Request, env: Env, account: Account, shareId: string): Promise<Response> {
  const share = await ownedShare(env, account, shareId, 'bot')
  const body = await readJsonBody(request, SMALL_BODY)
  const pinned = isRecord(body) && typeof body.pinnedVersionId === 'string' ? body.pinnedVersionId : ''
  const expected = isRecord(body) && typeof body.expectedVersionId === 'string' ? body.expectedVersionId : ''
  if (!(await versionOf(env, share.package_id, requireId(pinned)))) {
    throw notFound('bot_package_version_not_found', 'No version has this id.')
  }
  // A replay that already moved the link to `pinned` is a success, not a conflict.
  if (share.pinned_version_id !== expected && share.pinned_version_id !== pinned) {
    throw new HttpError(409, 'bot_share_moved', 'The link was moved since you last saw it.')
  }
  await env.DB.prepare('UPDATE shares SET pinned_version_id = ?2 WHERE id = ?1').bind(share.id, pinned).run()
  return json({ share: { id: share.id, url: shareUrl(env, share), pinnedVersionId: pinned } })
}

async function revokeShare(env: Env, account: Account, shareId: string, kind: PackageKind): Promise<Response> {
  const share = await ownedShare(env, account, shareId, kind)
  await env.DB.prepare('UPDATE shares SET revoked_at = ?2 WHERE id = ?1')
    .bind(share.id, new Date().toISOString())
    .run()
  return noContent()
}

async function listShares(env: Env, account: Account, kind: PackageKind): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT shares.*, packages.name AS package_name, packages.description AS package_description
       FROM shares JOIN packages ON packages.id = shares.package_id
      WHERE shares.owner = ?1 AND shares.kind = ?2 AND shares.revoked_at IS NULL AND packages.deleted_at IS NULL
      ORDER BY shares.created_at DESC LIMIT 500`
  )
    .bind(account.id, kind)
    .all<ShareRow & { package_name: string; package_description: string }>()
  const shares = rows.results.map((row) =>
    kind === 'bot'
      ? {
          id: row.id,
          url: shareUrl(env, row),
          pinnedVersionId: row.pinned_version_id ?? undefined,
          packageId: row.package_id,
          name: row.package_name,
          createdAt: row.created_at,
          canonical: row.canonical === 1
        }
      : {
          id: row.id,
          url: shareUrl(env, row),
          packageId: row.package_id,
          name: row.package_name,
          description: row.package_description,
          createdAt: row.created_at,
          ...(row.expires_at ? { expiresAt: row.expires_at } : {})
        }
  )
  return json({ shares })
}

async function resolveShare(request: Request, env: Env, shareId: string, kind: PackageKind): Promise<Response> {
  const { share } = await liveShare(env, shareId, kind)
  const version = await servedVersion(env, share)
  if (kind === 'bot') {
    movedUnless(share, version, new URL(request.url).searchParams.get('versionId'))
    return json({ share: { id: share.id, version: await botVersionView(env, share, version) } })
  }
  return json({ share: { id: share.id, version: versionView(version) } })
}

async function shareGrant(request: Request, env: Env, shareId: string, kind: PackageKind): Promise<Response> {
  const { share } = await liveShare(env, shareId, kind)
  const body = await readJsonBody(request, SMALL_BODY)
  const version = await servedVersion(env, share)
  movedUnless(share, version, isRecord(body) ? body.versionId : undefined)
  const view = kind === 'bot' ? await botVersionView(env, share, version) : versionView(version)
  return json({ grant: await grantFor(env, version), version: view })
}

/** Data a landing page shows for a link; null when the link is stopped or gone. */
export async function shareLanding(
  env: Env,
  shareId: string,
  kind: PackageKind
): Promise<{ name: string; description: string; publisher: string | null } | null> {
  try {
    const { share } = await liveShare(env, shareId, kind)
    const version = await servedVersion(env, share)
    const manifest = JSON.parse(version.manifest) as Record<string, unknown>
    const name = kind === 'bot' && typeof manifest.displayName === 'string' ? manifest.displayName : version.name
    return { name, description: version.description, publisher: (await publisherOf(env, share.owner)).displayName }
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      return null
    }
    throw error
  }
}

type Route = { method: string; pattern: RegExp; auth: boolean; run: (args: RouteArgs) => Promise<Response> }
type RouteArgs = { request: Request; env: Env; account: Account; params: string[] }

const ROUTES: Route[] = [
  { method: 'POST', pattern: /^\/v1\/skill-packages\/uploads$/, auth: true, run: (a) => beginUpload(a.request, a.env, a.account) },
  { method: 'POST', pattern: /^\/v1\/skill-packages\/uploads\/([^/]+)\/finalize$/, auth: true, run: (a) => finalizeUpload(a.request, a.env, a.account, a.params[0]) },
  { method: 'GET', pattern: /^\/v1\/skill-packages\/by-name\/([^/]+)$/, auth: true, run: (a) => packageByName(a.env, a.account, 'skill', a.params[0]) },
  { method: 'GET', pattern: /^\/v1\/bot-packages\/by-name\/([^/]+)$/, auth: true, run: (a) => packageByName(a.env, a.account, 'bot', a.params[0]) },
  { method: 'GET', pattern: /^\/v1\/skill-packages\/([^/]+)$/, auth: true, run: (a) => packageDetails(a.env, a.account, a.params[0]) },
  { method: 'DELETE', pattern: /^\/v1\/skill-packages\/([^/]+)$/, auth: true, run: (a) => deletePackage(a.env, a.account, a.params[0]) },
  { method: 'POST', pattern: /^\/v1\/skill-packages\/([^/]+)\/versions\/([^/]+)\/download-grants$/, auth: true, run: (a) => ownerVersionGrant(a.env, a.account, a.params[0], a.params[1]) },
  { method: 'POST', pattern: /^\/v1\/skill-packages\/([^/]+)\/shares$/, auth: true, run: (a) => createSkillShare(a.request, a.env, a.account, a.params[0]) },
  { method: 'POST', pattern: /^\/v1\/bot-packages\/([^/]+)\/shares$/, auth: true, run: (a) => canonicalBotShare(a.request, a.env, a.account, a.params[0]) },
  { method: 'GET', pattern: /^\/v1\/skill-shares$/, auth: true, run: (a) => listShares(a.env, a.account, 'skill') },
  { method: 'GET', pattern: /^\/v1\/bot-shares$/, auth: true, run: (a) => listShares(a.env, a.account, 'bot') },
  { method: 'DELETE', pattern: /^\/v1\/skill-shares\/([^/]+)$/, auth: true, run: (a) => revokeShare(a.env, a.account, a.params[0], 'skill') },
  { method: 'DELETE', pattern: /^\/v1\/bot-shares\/([^/]+)$/, auth: true, run: (a) => revokeShare(a.env, a.account, a.params[0], 'bot') },
  { method: 'PATCH', pattern: /^\/v1\/bot-shares\/([^/]+)$/, auth: true, run: (a) => repointBotShare(a.request, a.env, a.account, a.params[0]) },
  { method: 'GET', pattern: /^\/v1\/skill-shares\/([^/]+)$/, auth: false, run: (a) => resolveShare(a.request, a.env, a.params[0], 'skill') },
  { method: 'GET', pattern: /^\/v1\/bot-shares\/([^/]+)$/, auth: false, run: (a) => resolveShare(a.request, a.env, a.params[0], 'bot') },
  { method: 'POST', pattern: /^\/v1\/skill-shares\/([^/]+)\/download-grants$/, auth: false, run: (a) => shareGrant(a.request, a.env, a.params[0], 'skill') },
  { method: 'POST', pattern: /^\/v1\/bot-shares\/([^/]+)\/download-grants$/, auth: false, run: (a) => shareGrant(a.request, a.env, a.params[0], 'bot') },
  { method: 'POST', pattern: /^\/v1\/uploads\/([^/]+)$/, auth: false, run: (a) => receiveUpload(a.request, a.env, a.params[0]) },
  { method: 'GET', pattern: /^\/v1\/downloads\/([^/]+)$/, auth: false, run: (a) => download(a.env, a.params[0]) }
]

/** Routes for packages, links, uploads and downloads; null when the path is none of them. */
export function packageRoute(
  request: Request,
  env: Env,
  path: string,
  account: () => Promise<Account>
): Promise<Response> | null {
  for (const route of ROUTES) {
    const match = route.pattern.exec(path)
    if (!match || route.method !== request.method) {
      continue
    }
    const params = match.slice(1).map((part) => decodeURIComponent(part))
    if (!route.auth) {
      return route.run({ request, env, account: { id: '', displayName: null }, params })
    }
    return account().then((who) => route.run({ request, env, account: who, params }))
  }
  return null
}

/** Cron: drop uploads never published and expired download grants. */
export async function purgeStalePackageData(env: Env, now = new Date()): Promise<void> {
  const stale = await env.DB.prepare(
    'SELECT id FROM uploads WHERE version_id IS NULL AND expires_at <= ?1 LIMIT 500'
  )
    .bind(now.toISOString())
    .all<{ id: string }>()
  if (stale.results.length > 0) {
    await env.BLOBS.delete(stale.results.map((row) => `uploads/${row.id}`))
    await env.DB.batch(stale.results.map((row) => env.DB.prepare('DELETE FROM uploads WHERE id = ?1').bind(row.id)))
  }
  await env.DB.prepare('DELETE FROM grants WHERE expires_at <= ?1').bind(now.toISOString()).run()
  const dayAgo = new Date(now.getTime() - 86_400_000).toISOString()
  await env.DB.prepare('DELETE FROM idempotency WHERE created_at <= ?1').bind(dayAgo).run()
  await env.DB.prepare('DELETE FROM rate_counts WHERE window_start <= ?1')
    .bind(Math.floor(now.getTime() / 1000) - 7200)
    .run()
}
