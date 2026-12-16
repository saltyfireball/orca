// What a published version is, read from the archive's own manifest: a skill package
// (manifest.json), a skill bundle (dev.orca.skill-sharing/manifest.json) or a bot package
// (dev.orca.bot-sharing/manifest.json). The desktop checks every file against the manifest when
// it installs; the server only needs the identity fields, so it checks those.
import { HttpError, ID_PATTERN, isRecord, SHA256_PATTERN } from './http'

export const MANIFEST_PATHS = {
  skill: 'manifest.json',
  bundle: 'dev.orca.skill-sharing/manifest.json',
  bot: 'dev.orca.bot-sharing/manifest.json'
} as const

export type PackageKind = 'skill' | 'bot'

export type VersionIdentity = {
  kind: PackageKind
  packageId: string
  versionId: string
  name: string
  description: string
  packageDigest: string
  createdAt: string
  manifest: Record<string, unknown>
}

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/
const BUNDLE_NAME = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/

function refuse(message: string): HttpError {
  return new HttpError(422, 'skill_package_manifest_invalid', message)
}

function field(manifest: Record<string, unknown>, name: string, pattern?: RegExp): string {
  const value = manifest[name]
  if (typeof value !== 'string' || (pattern && !pattern.test(value))) {
    throw refuse(`The package manifest's ${name} is missing or not valid.`)
  }
  return value
}

export function versionIdentity(path: string, manifest: unknown): VersionIdentity {
  if (!isRecord(manifest) || manifest.schemaVersion !== 1) {
    throw refuse('The package manifest is not a version 1 manifest.')
  }
  const common = {
    packageId: field(manifest, 'packageId', ID_PATTERN),
    versionId: field(manifest, 'versionId', ID_PATTERN),
    description: field(manifest, 'description').slice(0, 4096),
    createdAt: field(manifest, 'createdAt'),
    manifest
  }
  if (path === MANIFEST_PATHS.bot) {
    if (manifest.kind !== 'bot') {
      throw refuse('The bot manifest does not say it is a bot.')
    }
    field(manifest, 'displayName')
    return {
      ...common,
      kind: 'bot',
      name: field(manifest, 'name', SKILL_NAME),
      packageDigest: field(manifest, 'botDigest', SHA256_PATTERN)
    }
  }
  if (path === MANIFEST_PATHS.bundle) {
    return {
      ...common,
      kind: 'skill',
      name: field(manifest, 'bundleName', BUNDLE_NAME),
      packageDigest: field(manifest, 'bundleDigest', SHA256_PATTERN)
    }
  }
  return {
    ...common,
    kind: 'skill',
    name: field(manifest, 'name', SKILL_NAME),
    packageDigest: field(manifest, 'packageDigest', SHA256_PATTERN)
  }
}
