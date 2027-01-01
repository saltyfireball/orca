// BAD-2353 (FORK.md "Rerun and fix checks"): asked once per Fix click, before the logs are read.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import { forkChecksMoved, forkShownCommit } from '#shared/fork/checks-commit'
import type { PRCheckDetail } from '#shared/github/checks/check-types'

type FetchPRChecks = typeof appStoreActions.fetchPRChecks

/**
 * True, and said in a toast, when the pull request has a newer commit than the shown checks. When
 * GitHub cannot be asked the fix goes on with what is shown, as before.
 */
export async function forkNewerCommitPushed(args: {
  shown: readonly PRCheckDetail[]
  repoPath: string
  prNumber: number
  branch?: string
  prRepo: Parameters<FetchPRChecks>[4]
  scope: Parameters<FetchPRChecks>[5]
}): Promise<boolean> {
  const head = forkShownCommit(args.shown)
  if (!head) {
    return false
  }
  const now = await appStoreActions
    .fetchPRChecks(args.repoPath, args.prNumber, args.branch, head, args.prRepo, {
      ...args.scope,
      force: true,
      throwOnError: true,
      wakeWslDistro: true
    })
    .catch(() => null)
  if (!now || !forkChecksMoved(head, now)) {
    return false
  }
  toast.message(
    translate(
      'fork.checksCommit.newer',
      'A newer commit was pushed to this pull request, so nothing was started. Look at its checks, then try again.'
    )
  )
  return true
}
