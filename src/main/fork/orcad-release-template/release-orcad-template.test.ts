// BAD-1473: a Dev build with no packaged orcad template deploys its matching release's template,
// taken from that release's Mac zip. Driven through materializeOrcadArtifact, the call an
// environment update and an SSH deploy make, with fetch answering a fake fork release.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import { FORK_RELEASES_URL } from '../../../shared/fork/fork-release-repo'
import { pinnedNodeRuntimeAsset } from '../../../shared/node-runtime/node-runtime-pin'
import {
  ORCAD_MOBILE_WEB_MANIFEST,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  ORCAD_TEMPLATE_TARGETS_DIR,
  orcadRipgrepArtifact,
  orcadTemplateCommonFilenames,
  orcadTemplateTargetFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  hasOrcadTemplate,
  materializeOrcadArtifact,
  resetOrcadArtifactMaterializationsForTests
} from '../../orcad/artifact-slots/orcad-artifact-materializer'
import { bundledManagedOrcadVersion } from '../../managed-server/lifecycle/updates/orcad-managed-auto-update'
import { RELEASE_ORCAD_TEMPLATE_CACHE_DIR } from './dev-build-orcad-template'
import {
  ReleaseOrcadTemplateFetchError,
  devBuildReleaseVersion,
  releaseMacZipFromManifest,
  resetReleaseOrcadTemplateForTests
} from './release-orcad-template'

const TARGET = 'darwin-arm64' as const
const PAGE_ASSETS = ['out/mobile-web/index.html']
const BROWSER = 'agent-browser-darwin-arm64'
const DEV_VERSION = '1.4.290001-dev.28627'

type Files = Record<string, string>

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function targetContents(filename: string): string {
  if (filename === ORCAD_SERVER_TARGET_FILENAME) {
    return `${TARGET}\n`
  }
  if (filename === ORCAD_NODE_RUNTIME_MARKER_FILENAME) {
    return `${pinnedNodeRuntimeAsset(TARGET).executableSha256}\n`
  }
  return `${TARGET}:${filename}`
}

function commonContents(filename: string, release: string): string {
  if (filename === ORCAD_MOBILE_WEB_MANIFEST) {
    return JSON.stringify({ assets: [{ path: 'index.html' }] })
  }
  return filename === 'orcad.js' ? `orcad-entry ${release}` : filename
}

/**
 * The Resources files of a packaged release app: its template, with the mobile manifest, the
 * darwin ripgrep and the browser kept beside it in Resources as a packaged build does.
 */
function packagedResources(release: string, omit: readonly string[] = []): Files {
  const files: Files = {}
  const commonSha256: Record<string, string> = {}
  const sharedManifest = `app.asar.unpacked/${ORCAD_MOBILE_WEB_MANIFEST}`
  // `omit`: an older release, cut before upstream added these files, has none of them.
  for (const filename of orcadTemplateCommonFilenames(PAGE_ASSETS)) {
    if (omit.includes(filename)) {
      continue
    }
    const text = commonContents(filename, release)
    commonSha256[filename] = sha256(text)
    files[filename === ORCAD_MOBILE_WEB_MANIFEST ? sharedManifest : `orcad-template/${filename}`] =
      text
  }
  const ripgrep = orcadRipgrepArtifact(TARGET)
  const targetFiles: Record<string, string> = {}
  for (const filename of orcadTemplateTargetFilenames(TARGET)) {
    const text = targetContents(filename)
    targetFiles[filename] = sha256(text)
    files[
      filename === ripgrep
        ? ripgrep
        : `orcad-template/${ORCAD_TEMPLATE_TARGETS_DIR}/${TARGET}/${filename}`
    ] = text
  }
  files[BROWSER] = 'browser'
  files[`orcad-template/${ORCAD_TEMPLATE_MANIFEST_FILENAME}`] = JSON.stringify({
    schemaVersion: 5,
    commonSha256,
    packagedCommonPaths: { [ORCAD_MOBILE_WEB_MANIFEST]: sharedManifest },
    targets: {
      [TARGET]: {
        files: targetFiles,
        packagedRipgrep: true,
        browserName: BROWSER,
        browserSha256: sha256('browser'),
        packagedBrowser: true
      }
    }
  })
  return files
}

function releaseZip(resources: Files): Uint8Array {
  const entries: Record<string, Uint8Array> = {
    'Blackfish.app/Contents/Info.plist': new TextEncoder().encode('plist'),
    'Blackfish.app/Contents/Resources/app.asar': new TextEncoder().encode('asar')
  }
  for (const [path, text] of Object.entries(resources)) {
    entries[`Blackfish.app/Contents/Resources/${path}`] = new TextEncoder().encode(text)
  }
  return zipSync(entries)
}

function macManifest(version: string, zip: Uint8Array, sha512?: string): string {
  const digest = sha512 ?? createHash('sha512').update(zip).digest('base64')
  const name = `Blackfish-${version}-arm64-mac.zip`
  return [
    `version: ${version}`,
    'files:',
    `  - url: ${name}`,
    `    sha512: ${digest}`,
    `    size: ${zip.byteLength}`,
    `path: ${name}`,
    `sha512: ${digest}`,
    ''
  ].join('\n')
}

type FakeRelease = { version: string; zip: Uint8Array; sha512?: string }

/** Answers fetch like GitHub: each release's latest-mac.yml and zip, and /latest for `latest`. */
function serveReleases(releases: FakeRelease[], latest?: string): string[] {
  const requested: string[] = []
  const routes = new Map<string, string | Uint8Array>()
  for (const release of releases) {
    const base = `${FORK_RELEASES_URL}/download/v${release.version}`
    const manifest = macManifest(release.version, release.zip, release.sha512)
    routes.set(`${base}/latest-mac.yml`, manifest)
    routes.set(`${base}/Blackfish-${release.version}-arm64-mac.zip`, release.zip)
    if (release.version === latest) {
      routes.set(`${FORK_RELEASES_URL}/latest/download/latest-mac.yml`, manifest)
    }
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      requested.push(url)
      const body = routes.get(url)
      return body === undefined
        ? new Response('Not Found', { status: 404 })
        : new Response(typeof body === 'string' ? body : Buffer.from(body), { status: 200 })
    })
  )
  return requested
}

const temporaryDirs: string[] = []
const originalResourcesPath = process.resourcesPath
const originalTemplatePath = process.env.ORCA_ORCAD_TEMPLATE_PATH
let previousEnvironment: AppEnvironment | null = null
let userData = ''

function installApp(version: string): void {
  const root = mkdtempSync(join(tmpdir(), 'release-orcad-template-'))
  temporaryDirs.push(root)
  // An app with no orcad template anywhere, as a Dev build is.
  const resourcesDir = join(root, 'Resources')
  mkdirSync(resourcesDir)
  userData = join(root, 'userData')
  delete process.env.ORCA_ORCAD_TEMPLATE_PATH
  Object.defineProperty(process, 'resourcesPath', {
    value: resourcesDir,
    configurable: true,
    writable: true
  })
  previousEnvironment ??= hasAppEnvironment() ? getAppEnvironment() : null
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => join(resourcesDir, 'app.asar'),
    getVersion: () => version,
    isPackaged: () => true,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  resetOrcadArtifactMaterializationsForTests()
  resetReleaseOrcadTemplateForTests()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Object.defineProperty(process, 'resourcesPath', {
    value: originalResourcesPath,
    configurable: true,
    writable: true
  })
  if (originalTemplatePath === undefined) {
    delete process.env.ORCA_ORCAD_TEMPLATE_PATH
  } else {
    process.env.ORCA_ORCAD_TEMPLATE_PATH = originalTemplatePath
  }
  if (previousEnvironment) {
    setAppEnvironment(previousEnvironment)
    previousEnvironment = null
  }
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('a Dev build with no packaged orcad template', () => {
  it("deploys its own release's template, fetched once and kept in userData", async () => {
    installApp(DEV_VERSION)
    const requested = serveReleases([
      { version: '1.4.290001', zip: releaseZip(packagedResources('1.4.290001')) }
    ])

    expect(hasOrcadTemplate()).toBe(true)
    const artifact = await materializeOrcadArtifact(TARGET)

    expect(readFileSync(join(artifact, 'orcad.js'), 'utf8')).toBe('orcad-entry 1.4.290001')
    expect(readFileSync(join(artifact, ...orcadRipgrepArtifact(TARGET).split('/')), 'utf8')).toBe(
      targetContents(orcadRipgrepArtifact(TARGET))
    )
    expect(readFileSync(join(artifact, BROWSER), 'utf8')).toBe('browser')
    expect(requested).toEqual([
      `${FORK_RELEASES_URL}/download/v1.4.290001/latest-mac.yml`,
      `${FORK_RELEASES_URL}/download/v1.4.290001/Blackfish-1.4.290001-arm64-mac.zip`
    ])
    const cache = join(userData, RELEASE_ORCAD_TEMPLATE_CACHE_DIR)
    expect(readdirSync(cache)).toEqual(['v1.4.290001'])
    expect(existsSync(join(cache, 'v1.4.290001', 'Resources', 'app.asar'))).toBe(false)

    // The update's candidate version comes from the same template.
    await expect(bundledManagedOrcadVersion(TARGET)).resolves.toMatch(/\+/)

    // A later session reuses the kept template: one manifest read, no second download.
    resetOrcadArtifactMaterializationsForTests()
    resetReleaseOrcadTemplateForTests()
    requested.length = 0
    await materializeOrcadArtifact(TARGET)
    expect(requested).toEqual([`${FORK_RELEASES_URL}/download/v1.4.290001/latest-mac.yml`])
  })

  it('takes the newest release when its own release is not out yet', async () => {
    installApp(DEV_VERSION)
    const requested = serveReleases(
      [{ version: '1.4.281009', zip: releaseZip(packagedResources('1.4.281009')) }],
      '1.4.281009'
    )

    const artifact = await materializeOrcadArtifact(TARGET)

    expect(readFileSync(join(artifact, 'orcad.js'), 'utf8')).toBe('orcad-entry 1.4.281009')
    expect(requested.at(-1)).toBe(
      `${FORK_RELEASES_URL}/download/v1.4.281009/Blackfish-1.4.281009-arm64-mac.zip`
    )
  })

  it('refuses a zip that does not match its release manifest and keeps nothing', async () => {
    installApp(DEV_VERSION)
    const zip = releaseZip(packagedResources('1.4.290001'))
    serveReleases([
      {
        version: '1.4.290001',
        zip,
        sha512: createHash('sha512').update('other bytes').digest('base64')
      }
    ])

    await expect(materializeOrcadArtifact(TARGET)).rejects.toBeInstanceOf(
      ReleaseOrcadTemplateFetchError
    )
    expect(readdirSync(join(userData, RELEASE_ORCAD_TEMPLATE_CACHE_DIR))).toEqual([])
  })

  it('fails when the zip lacks a Resources file the template points at', async () => {
    installApp(DEV_VERSION)
    const resources = packagedResources('1.4.290001')
    delete resources[BROWSER]
    serveReleases([{ version: '1.4.290001', zip: releaseZip(resources) }])

    await expect(materializeOrcadArtifact(TARGET)).rejects.toThrow(
      `The release zip lacks ${BROWSER}`
    )
  })
})

describe('a Dev build whose own release comes out after it first looked', () => {
  const DEV = '1.4.291001-dev.29029'
  const OLDER = '1.4.290001'
  const OWN = '1.4.291001'
  // A worker entry the server bundle needs, missing from the older release's template.
  const NEWER_FILE = 'fork-token-usage-worker-entry.js'

  it('takes its own release once published, though the older template is held and kept', async () => {
    installApp(DEV)
    serveReleases([{ version: OLDER, zip: releaseZip(packagedResources(OLDER)) }], OLDER)
    const first = await materializeOrcadArtifact(TARGET)
    expect(readFileSync(join(first, 'orcad.js'), 'utf8')).toBe(`orcad-entry ${OLDER}`)

    // Same session: the matching release is published.
    const requested = serveReleases(
      [
        { version: OLDER, zip: releaseZip(packagedResources(OLDER)) },
        { version: OWN, zip: releaseZip(packagedResources(OWN)) }
      ],
      OWN
    )
    const second = await materializeOrcadArtifact(TARGET)

    expect(readFileSync(join(second, 'orcad.js'), 'utf8')).toBe(`orcad-entry ${OWN}`)
    expect(requested).toEqual([
      `${FORK_RELEASES_URL}/download/v${OWN}/latest-mac.yml`,
      `${FORK_RELEASES_URL}/download/v${OWN}/Blackfish-${OWN}-arm64-mac.zip`
    ])
    expect(readdirSync(join(userData, RELEASE_ORCAD_TEMPLATE_CACHE_DIR))).toEqual([`v${OWN}`])

    // Its own release is then held: no further look this session.
    requested.length = 0
    await materializeOrcadArtifact(TARGET)
    expect(requested).toEqual([])
  })

  it('keeps the held older template while the releases cannot be reached', async () => {
    installApp(DEV)
    serveReleases([{ version: OLDER, zip: releaseZip(packagedResources(OLDER)) }], OLDER)
    await materializeOrcadArtifact(TARGET)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed')
      })
    )

    const artifact = await materializeOrcadArtifact(TARGET)

    expect(readFileSync(join(artifact, 'orcad.js'), 'utf8')).toBe(`orcad-entry ${OLDER}`)
  })

  it('names the release it needs when the older template lacks a file, then takes that release', async () => {
    installApp(DEV)
    const olderLacking = { version: OLDER, zip: releaseZip(packagedResources(OLDER, [NEWER_FILE])) }
    serveReleases([olderLacking], OLDER)

    const refused = materializeOrcadArtifact(TARGET)
    await expect(refused).rejects.toBeInstanceOf(ReleaseOrcadTemplateFetchError)
    await expect(refused).rejects.toThrow(
      `Dev build ${DEV} needs the orcad template of release v${OWN}, which is not out yet. ` +
        `The newest release, v${OLDER}, is older and its template lacks ${NEWER_FILE}.`
    )
    // The older template stays on disk, as on a Mac that looked before the release was out.
    expect(readdirSync(join(userData, RELEASE_ORCAD_TEMPLATE_CACHE_DIR))).toEqual([`v${OLDER}`])

    // A later session, after the release is published, takes it over the kept older one.
    resetOrcadArtifactMaterializationsForTests()
    resetReleaseOrcadTemplateForTests()
    serveReleases([olderLacking, { version: OWN, zip: releaseZip(packagedResources(OWN)) }], OWN)
    const artifact = await materializeOrcadArtifact(TARGET)

    expect(readFileSync(join(artifact, 'orcad.js'), 'utf8')).toBe(`orcad-entry ${OWN}`)
    expect(existsSync(join(artifact, NEWER_FILE))).toBe(true)
    expect(readdirSync(join(userData, RELEASE_ORCAD_TEMPLATE_CACHE_DIR))).toEqual([`v${OWN}`])
  })
})

describe('a release build with no packaged orcad template', () => {
  it('still reports the template missing and fetches nothing', async () => {
    installApp('1.4.290001')
    const requested = serveReleases([
      { version: '1.4.290001', zip: releaseZip(packagedResources('1.4.290001')) }
    ])

    expect(hasOrcadTemplate()).toBe(false)
    await expect(materializeOrcadArtifact(TARGET)).rejects.toThrow(
      'The packaged orcad deployment template is missing'
    )
    expect(requested).toEqual([])
  })
})

describe('release manifest reading', () => {
  it('maps a Dev version to the release it leads up to', () => {
    expect(devBuildReleaseVersion(DEV_VERSION)).toBe('1.4.290001')
    expect(devBuildReleaseVersion('1.4.290001')).toBeNull()
    expect(devBuildReleaseVersion('1.4.290001-rc.1')).toBeNull()
  })

  it('rejects a zip named by a path or URL instead of a bare asset name', () => {
    const zip = new Uint8Array([1, 2, 3])
    const good = macManifest('1.4.290001', zip)
    expect(releaseMacZipFromManifest(good, 'https://example.test/r')?.url).toBe(
      'https://example.test/r/Blackfish-1.4.290001-arm64-mac.zip'
    )
    expect(
      releaseMacZipFromManifest(
        good.replace(
          'url: Blackfish-1.4.290001-arm64-mac.zip',
          'url: https://elsewhere.test/a.zip'
        ),
        'https://example.test/r'
      )
    ).toBeNull()
    expect(
      releaseMacZipFromManifest(
        good.replace('url: Blackfish-1.4.290001-arm64-mac.zip', 'url: ../a.zip'),
        'https://example.test/r'
      )
    ).toBeNull()
  })
})
