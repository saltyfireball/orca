// BAD-1473 (FORK.md "Release orcad template for a Dev build"): when a Dev build's own release is
// not out yet it deploys the newest older release's template. That template is older code: it can
// lack a file this build's materializer requires (a worker entry added upstream after it was
// cut). This names those files before the materializer would fail with a bare "manifest omits".
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  orcadTemplateCommonFilenames,
  orcadTemplateTargetFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  orcadStandaloneTemplateCommonFilenames,
  orcadStandaloneTemplateTargetFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-artifacts'
import {
  OrcadTemplateManifestSchema,
  isStandaloneBunTemplateManifest
} from '../../orcad/artifact-slots/orcad-template-manifest'

/** The files this build requires that the template's manifest does not list, sorted. */
export async function templateFilesMissingForThisBuild(templateDir: string): Promise<string[]> {
  const manifest = OrcadTemplateManifestSchema.parse(
    JSON.parse(await readFile(join(templateDir, ORCAD_TEMPLATE_MANIFEST_FILENAME), 'utf8'))
  )
  const standalone = isStandaloneBunTemplateManifest(manifest)
  const missing = new Set<string>()
  // Page assets come from the template's own list, so only the fixed files are checked.
  const common = standalone
    ? orcadStandaloneTemplateCommonFilenames([])
    : orcadTemplateCommonFilenames([])
  for (const filename of common) {
    if (!manifest.commonSha256[filename]) {
      missing.add(filename)
    }
  }
  for (const [target, entry] of Object.entries(manifest.targets)) {
    const files = standalone
      ? orcadStandaloneTemplateTargetFilenames(target)
      : orcadTemplateTargetFilenames(target)
    for (const filename of files) {
      if (!entry.files[filename]) {
        missing.add(`${target} ${filename}`)
      }
    }
  }
  return [...missing].sort()
}
