// Fork (BAD-2310): brings the LaunchAgent an earlier version installed for this profile's server up to
// date at the first start after an update. Keep electron out of this file.
import { lstat, readFile } from 'node:fs/promises'
import { withInteractiveProcessType } from '#shared/fork/serve-launch-agent'
import { stageCredentialFile } from '../../credentials/credential-file-io'
import { findForkServerInstall, type ForkInstallLookup } from './server-update-install'

/**
 * Adds ProcessType to the installed plist; answers its path when it changed. launchd reads the file
 * when it loads the job: at the next login, or `orca serve service install`.
 */
export async function raiseLaunchAgentPriority(lookup: ForkInstallLookup): Promise<string | null> {
  if (lookup.platform !== 'darwin') {
    return null
  }
  const install = await findForkServerInstall(lookup)
  if ('problem' in install) {
    return null
  }
  const { unitPath } = install.service
  // A linked plist belongs to whoever keeps its target.
  if (!(await lstat(unitPath)).isFile()) {
    return null
  }
  const installed = await readFile(unitPath, 'utf8')
  const raised = withInteractiveProcessType(installed)
  if (raised === installed) {
    return null
  }
  const published = async (): Promise<boolean> => (await readFile(unitPath, 'utf8')) === installed
  await stageCredentialFile(unitPath, raised, { shouldPublish: published })
  return unitPath
}
