// BAD-1473 (FORK.md "Release orcad template for a Dev build"): a Dev build from the dev lane ships
// no orcad deployment template (the Mac lane cannot build the Linux and Windows server slots), so
// on its own it can neither deploy nor update an SSH-managed Orca server. When the app runs a Dev
// build and finds no packaged template, the template comes from the matching fork release's Mac
// zip instead: the release named by the Dev version's own X.Y.Z when it is out, else the newest
// release below it. The zip is checked against the sha512 its latest-mac.yml names, the template
// and the Resources files its manifest points at are taken out of it, and the result is kept in
// userData per release. The materializer then hashes every file against that manifest as it does
// for a packaged template.
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, mkdir, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
// BAD-1392: the extracted release can hold an .asar, so trees go through the archive-safe rm.
import { rm } from '../../filesystem/asar-transparent-fs'
import { parse } from 'yaml'
import { FORK_RELEASES_URL } from '../../../shared/fork/fork-release-repo'
import { ReleaseOrcadTemplateFetchError } from './release-template-error'
import { RELEASE_TEMPLATE_DIR, extractReleaseTemplate } from './release-template-zip'
import { templateFilesMissingForThisBuild } from './release-template-coverage'

export { ReleaseOrcadTemplateFetchError }

/** A Dev build's version: the next release's X.Y.Z with `-dev.<commit count>` (dev-build.mjs). */
const DEV_VERSION_RE = /^(\d+)\.(\d+)\.(\d+)-dev\.\d+$/
const RELEASE_VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/
const COMPLETE_MARKER = '.release-template-complete'
const MANIFEST_TIMEOUT_MS = 15_000
// About 270 MB; a slow line still finishes, a dead one does not hang a deploy forever.
const ZIP_TIMEOUT_MS = 20 * 60_000
const MAX_ZIP_BYTES = 2 * 1024 * 1024 * 1024

export function isForkDevBuildVersion(version: string): boolean {
  return DEV_VERSION_RE.test(version)
}

/** The release X.Y.Z a Dev version leads up to, or null for any other version. */
export function devBuildReleaseVersion(version: string): string | null {
  const match = DEV_VERSION_RE.exec(version)
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null
}

function versionParts(version: string): number[] | null {
  const match = RELEASE_VERSION_RE.exec(version)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

function compareReleaseVersions(left: number[], right: number[]): number {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) {
      return left[index] - right[index]
    }
  }
  return 0
}

export type ReleaseMacZip = { version: string; url: string; sha512: string; size: number }

/** The Mac zip a release's latest-mac.yml names, or null when the text is not such a manifest. */
export function releaseMacZipFromManifest(
  text: string,
  downloadBase: string
): ReleaseMacZip | null {
  let parsed: unknown
  try {
    parsed = parse(text)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') {
    return null
  }
  const manifest = parsed as { version?: unknown; files?: unknown }
  const version = typeof manifest.version === 'string' ? manifest.version.trim() : ''
  if (!versionParts(version) || !Array.isArray(manifest.files)) {
    return null
  }
  const zip = (manifest.files as { url?: unknown; sha512?: unknown; size?: unknown }[]).find(
    (file) => typeof file?.url === 'string' && file.url.endsWith('.zip')
  )
  if (
    !zip ||
    typeof zip.url !== 'string' ||
    // A bare asset name: the zip must come from the same release folder.
    !/^[A-Za-z0-9][A-Za-z0-9._-]*\.zip$/.test(zip.url) ||
    typeof zip.sha512 !== 'string' ||
    !/^[A-Za-z0-9+/]{86}==$/.test(zip.sha512) ||
    typeof zip.size !== 'number' ||
    !Number.isInteger(zip.size) ||
    zip.size <= 0 ||
    zip.size > MAX_ZIP_BYTES
  ) {
    return null
  }
  return { version, url: `${downloadBase}/${zip.url}`, sha512: zip.sha512, size: zip.size }
}

async function fetchReleaseMacZip(downloadBase: string): Promise<ReleaseMacZip | null> {
  let response: Response
  try {
    response = await fetch(`${downloadBase}/latest-mac.yml`, {
      signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS)
    })
  } catch (error) {
    throw new ReleaseOrcadTemplateFetchError(
      `Could not reach the fork's releases for the orcad template: ${String(error)}`,
      { cause: error }
    )
  }
  if (response.status === 404) {
    return null
  }
  if (!response.ok) {
    throw new ReleaseOrcadTemplateFetchError(
      `The fork's release manifest answered ${response.status} (${downloadBase})`
    )
  }
  return releaseMacZipFromManifest(await response.text(), downloadBase)
}

/**
 * The release whose template a Dev build deploys: the release of its own X.Y.Z when it is out
 * (that is what the Dev build led up to), else the newest release when that is older.
 */
export async function pickReleaseMacZipForDevBuild(appVersion: string): Promise<ReleaseMacZip> {
  const releaseVersion = devBuildReleaseVersion(appVersion)
  const wanted = releaseVersion ? versionParts(releaseVersion) : null
  if (!releaseVersion || !wanted) {
    throw new ReleaseOrcadTemplateFetchError(`${appVersion} is not a Dev build version`)
  }
  const exact = await fetchReleaseMacZip(`${FORK_RELEASES_URL}/download/v${releaseVersion}`)
  if (exact && exact.version === releaseVersion) {
    return exact
  }
  const latest = await fetchReleaseMacZip(`${FORK_RELEASES_URL}/latest/download`)
  const latestParts = latest ? versionParts(latest.version) : null
  if (!latest || !latestParts || compareReleaseVersions(latestParts, wanted) >= 0) {
    throw new ReleaseOrcadTemplateFetchError(
      `No fork release has an orcad template for Dev build ${appVersion}`
    )
  }
  // The latest feed names its zip by file name only; download it from its own tag's folder.
  return {
    ...latest,
    url: `${FORK_RELEASES_URL}/download/v${latest.version}/${latest.url.split('/').pop()}`
  }
}

async function downloadVerifiedZip(zip: ReleaseMacZip, destination: string): Promise<void> {
  let response: Response
  try {
    response = await fetch(zip.url, { signal: AbortSignal.timeout(ZIP_TIMEOUT_MS) })
  } catch (error) {
    throw new ReleaseOrcadTemplateFetchError(`Could not download ${zip.url}: ${String(error)}`, {
      cause: error
    })
  }
  if (!response.ok || !response.body) {
    throw new ReleaseOrcadTemplateFetchError(`Downloading ${zip.url} answered ${response.status}`)
  }
  const hash = createHash('sha512')
  let bytes = 0
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.byteLength
      if (bytes > zip.size) {
        callback(new ReleaseOrcadTemplateFetchError(`${zip.url} is larger than its manifest says`))
        return
      }
      hash.update(chunk)
      callback(null, chunk)
    }
  })
  try {
    await pipeline(
      Readable.fromWeb(response.body as WebReadableStream<Uint8Array>),
      meter,
      createWriteStream(destination, { mode: 0o600 })
    )
  } catch (error) {
    if (error instanceof ReleaseOrcadTemplateFetchError) {
      throw error
    }
    throw new ReleaseOrcadTemplateFetchError(`Downloading ${zip.url} failed: ${String(error)}`, {
      cause: error
    })
  }
  if (bytes !== zip.size || hash.digest('base64') !== zip.sha512) {
    throw new ReleaseOrcadTemplateFetchError(
      `${zip.url} does not match the size and sha512 its release manifest names`
    )
  }
}

/** userData/orcad-release-templates/v<version>/Resources/orcad-template once complete. */
function releaseTemplateDir(cacheRoot: string, version: string): string {
  return join(cacheRoot, `v${version}`, 'Resources', RELEASE_TEMPLATE_DIR)
}

type ReleaseTemplate = { version: string; templateDir: string }

async function fillReleaseTemplate(
  appVersion: string,
  cacheRoot: string
): Promise<ReleaseTemplate> {
  const zip = await pickReleaseMacZipForDevBuild(appVersion)
  const template = await downloadReleaseTemplate(zip, cacheRoot)
  if (zip.version !== devBuildReleaseVersion(appVersion)) {
    await refuseTemplateOlderThanBuild(template, appVersion)
  }
  return template
}

/**
 * An older release's template is older code. When it lacks a file this build requires, the
 * deploy cannot work until this build's own release is out: say so, naming that release.
 */
async function refuseTemplateOlderThanBuild(
  template: ReleaseTemplate,
  appVersion: string
): Promise<void> {
  const missing = await templateFilesMissingForThisBuild(template.templateDir)
  if (missing.length > 0) {
    throw new ReleaseOrcadTemplateFetchError(
      `Dev build ${appVersion} needs the orcad template of release v${devBuildReleaseVersion(appVersion)}, which is not out yet. ` +
        `The newest release, v${template.version}, is older and its template lacks ${missing.join(', ')}. ` +
        'Try again once that release is published.'
    )
  }
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

async function downloadReleaseTemplate(
  zip: ReleaseMacZip,
  cacheRoot: string
): Promise<ReleaseTemplate> {
  const finalRoot = join(cacheRoot, `v${zip.version}`)
  const template = { version: zip.version, templateDir: releaseTemplateDir(cacheRoot, zip.version) }
  if (await exists(join(finalRoot, COMPLETE_MARKER))) {
    return template
  }
  await mkdir(cacheRoot, { recursive: true })
  const stagingRoot = join(cacheRoot, `.staging-${process.pid}-${randomUUID()}`)
  const zipPath = join(cacheRoot, `.download-${process.pid}-${randomUUID()}.zip`)
  try {
    console.log(`[orcad-release-template] fetching the v${zip.version} orcad template`)
    await downloadVerifiedZip(zip, zipPath)
    await extractReleaseTemplate(zipPath, join(stagingRoot, 'Resources'))
    await writeFile(join(stagingRoot, COMPLETE_MARKER), `${zip.sha512}\n`)
    await rm(finalRoot, { recursive: true, force: true })
    await rename(stagingRoot, finalRoot)
  } finally {
    await rm(zipPath, { force: true })
    await rm(stagingRoot, { recursive: true, force: true })
  }
  // Keep one release: an older one is never picked again by this build.
  for (const entry of await readdir(cacheRoot)) {
    if (entry !== `v${zip.version}` && /^v\d+\.\d+\.\d+$/.test(entry)) {
      await rm(join(cacheRoot, entry), { recursive: true, force: true })
    }
  }
  return template
}

let inFlight: { key: string; promise: Promise<string> } | null = null
let resolved: ({ key: string } & ReleaseTemplate) | null = null

/**
 * The template directory of the release matching this Dev build (kept on disk per release).
 * Its own release's template is held for the session. An older release's is not: each call looks
 * again, so the matching release is taken as soon as it is published, even in a session that
 * started before it was (the older one is used only while the look fails). Throws
 * ReleaseOrcadTemplateFetchError when no usable template can be had.
 */
export async function ensureReleaseOrcadTemplate(args: {
  appVersion: string
  cacheRoot: string
}): Promise<string> {
  const key = `${args.appVersion}\0${args.cacheRoot}`
  const candidate = resolved?.key === key ? resolved : null
  const held = candidate && (await exists(candidate.templateDir)) ? candidate : null
  if (held && held.version === devBuildReleaseVersion(args.appVersion)) {
    return held.templateDir
  }
  // Why no await from here to `inFlight = entry`: concurrent callers share one fetch.
  if (inFlight?.key === key) {
    return inFlight.promise
  }
  const promise = fillReleaseTemplate(args.appVersion, args.cacheRoot).then(
    (template) => {
      resolved = { key, ...template }
      return template.templateDir
    },
    (error: unknown) => {
      // Offline or GitHub down: the older template this session already checked still serves.
      if (held && error instanceof ReleaseOrcadTemplateFetchError) {
        console.warn(
          `[orcad-release-template] keeping the v${held.version} template: ${error.message}`
        )
        return held.templateDir
      }
      throw error instanceof ReleaseOrcadTemplateFetchError
        ? error
        : new ReleaseOrcadTemplateFetchError(
            `Could not set up the release orcad template: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error }
          )
    }
  )
  const entry = { key, promise }
  inFlight = entry
  promise
    .finally(() => {
      if (inFlight === entry) {
        inFlight = null
      }
    })
    .catch(() => undefined)
  return promise
}

export function resetReleaseOrcadTemplateForTests(): void {
  inFlight = null
  resolved = null
}
