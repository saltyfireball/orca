import { forkSkillDownloadOrigins } from '../../fork/blackfish-share/blackfish-share-hosts'

/** Where a skill or bot package may be downloaded from; a dev build adds the configured test origins. */
export function skillPackageDownloadOrigins(allowConfiguredOrigins: boolean): string[] {
  // Fork (BAD-1890): Blackfish's download grants are served by its share host.
  const origins = forkSkillDownloadOrigins(['https://storage.googleapis.com'])
  if (allowConfiguredOrigins && process.env.ORCA_SKILL_PACKAGE_DOWNLOAD_ORIGINS) {
    origins.push(
      ...process.env.ORCA_SKILL_PACKAGE_DOWNLOAD_ORIGINS.split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
    )
  }
  return [...new Set(origins)]
}
