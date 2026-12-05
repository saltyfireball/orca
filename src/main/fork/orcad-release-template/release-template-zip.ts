// BAD-1473: takes a release's orcad template, and the Resources files it points at, out of the
// release's Mac zip without unpacking the rest.
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeAll } from '../../../shared/archives/archive-file-write'
import {
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  orcadTemplatePackagedRipgrep
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { OrcadTemplateManifestSchema } from '../../orcad/artifact-slots/orcad-template-manifest'
import { ReleaseOrcadTemplateFetchError } from './release-template-error'

export const RELEASE_TEMPLATE_DIR = 'orcad-template'
/** Zip entries under the app's Resources folder, whatever the app's name. */
const RESOURCES_ENTRY_RE = /^[^/]+\.app\/Contents\/Resources\/(.+)$/

function isSafeRelativePath(path: string): boolean {
  return (
    path.length > 0 &&
    !path.startsWith('/') &&
    !path.includes('\\') &&
    path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
  )
}

/**
 * Writes each file entry under the app's Resources folder that `wanted` accepts into
 * `resourcesDir`, at the same Resources-relative path. Returns the paths written.
 */
async function extractResources(
  zipPath: string,
  resourcesDir: string,
  wanted: (relative: string) => boolean
): Promise<Set<string>> {
  const { Unzip, UnzipInflate } = await import('fflate')
  const written = new Set<string>()
  const pending: { relative: string; data: Uint8Array }[] = []
  const failures: string[] = []
  const unzip = new Unzip((file) => {
    const relative = RESOURCES_ENTRY_RE.exec(file.name)?.[1]
    if (!relative || relative.endsWith('/') || !wanted(relative)) {
      return
    }
    if (!isSafeRelativePath(relative) || written.has(relative)) {
      failures.push(`has an unsafe or repeated entry ${JSON.stringify(file.name)}`)
      return
    }
    written.add(relative)
    pending.push({ relative, data: new Uint8Array(0) })
    file.ondata = (error, data) => {
      if (error) {
        failures.push(`has an unreadable ${file.name}: ${error.message}`)
        return
      }
      pending.push({ relative, data })
    }
    file.start()
  })
  unzip.register(UnzipInflate)
  const handles = new Map<string, FileHandle>()
  const flush = async (): Promise<void> => {
    for (const { relative, data } of pending.splice(0)) {
      let handle = handles.get(relative)
      if (!handle) {
        const destination = join(resourcesDir, ...relative.split('/'))
        await mkdir(dirname(destination), { recursive: true })
        handle = await open(destination, 'wx', 0o600)
        handles.set(relative, handle)
      }
      await writeAll(handle, data)
    }
    if (failures.length > 0) {
      throw new ReleaseOrcadTemplateFetchError(`The release zip ${failures[0]}.`)
    }
  }
  try {
    for await (const chunk of createReadStream(zipPath)) {
      unzip.push(chunk as Uint8Array, false)
      await flush()
    }
    unzip.push(new Uint8Array(0), true)
    await flush()
  } finally {
    await Promise.all([...handles.values()].map((handle) => handle.close()))
  }
  return written
}

/** Resources-relative files outside the template that a packaged template's manifest points at. */
export function packagedTemplateReferences(manifestText: string): string[] {
  const manifest = OrcadTemplateManifestSchema.parse(JSON.parse(manifestText))
  const references = new Set<string>(Object.values(manifest.packagedCommonPaths ?? {}))
  for (const [target, entry] of Object.entries(manifest.targets)) {
    const ripgrep = orcadTemplatePackagedRipgrep(
      manifest.schemaVersion,
      target,
      entry.packagedRipgrep
    )
    if (ripgrep) {
      references.add(ripgrep)
    }
    if (entry.packagedBrowser && entry.browserName) {
      references.add(entry.browserName)
    }
  }
  return [...references].sort()
}

export async function extractReleaseTemplate(zipPath: string, resourcesDir: string): Promise<void> {
  const prefix = `${RELEASE_TEMPLATE_DIR}/`
  const template = await extractResources(zipPath, resourcesDir, (relative) =>
    relative.startsWith(prefix)
  )
  if (!template.has(`${prefix}${ORCAD_TEMPLATE_MANIFEST_FILENAME}`)) {
    throw new ReleaseOrcadTemplateFetchError('The release zip carries no orcad template')
  }
  const references = packagedTemplateReferences(
    await readFile(
      join(resourcesDir, RELEASE_TEMPLATE_DIR, ORCAD_TEMPLATE_MANIFEST_FILENAME),
      'utf8'
    )
  )
  const wanted = new Set(references)
  const found = await extractResources(zipPath, resourcesDir, (relative) => wanted.has(relative))
  const missing = references.filter((reference) => !found.has(reference))
  if (missing.length > 0) {
    throw new ReleaseOrcadTemplateFetchError(
      `The release zip lacks ${missing[0]}, which its orcad template points at`
    )
  }
}
