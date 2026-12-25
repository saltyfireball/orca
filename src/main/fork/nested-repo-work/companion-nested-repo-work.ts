// BAD-2120: the nested repository check for one checkout of a multi-repo workspace, named in the refusal.
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { forkRefuseNestedRepoWork } from './nested-repo-work'

export function forkRefuseCompanionNestedRepoWork(member: {
  checkoutPath: string
  displayName?: string
}): Promise<void> {
  const wslDistro = parseWslUncPath(member.checkoutPath)?.distro
  return forkRefuseNestedRepoWork(
    member.checkoutPath,
    wslDistro ? { wslDistro } : {},
    member.displayName
  )
}
