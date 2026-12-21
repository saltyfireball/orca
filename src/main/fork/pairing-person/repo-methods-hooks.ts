// Fork hooks for repo.ts (BAD-2020). That upstream file sits at max-lines, so the GitHub account
// hold and its clone-cancel methods import come through this module's one namespace import (since
// v1.4.317).
export { forkHoldRepoGhAccount } from './repo-gh-account-person'
export { REPO_CLONE_CANCEL_METHODS } from '../../runtime/rpc/methods/projects/repo-clone-cancel-methods'
