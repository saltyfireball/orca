// Branch clashes (BAD-1203): each check asked every project the same questions (its remotes twice,
// the remote's URL, the remote's HEAD, the base commit) and listed its worktrees: six git runs per
// project every 5.5 minutes, idle or not. Those answers are now kept until the repository's git state
// moves (worktree HEADs and tips, packed refs, config, FETCH_HEAD, the base ref) or STATE_CACHE_MS
// passes, the same rule as the held-worktree cache (BAD-1190). A failed worktree listing is not kept.
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveGitCommonDirectory } from '../../../shared/git/metadata/git-common-directory'
import { isSafeRefName } from '../../../shared/fork/lost-work'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { readRepoWorktreeAdminFingerprint } from '../../runtime/workspaces/catalog/repo-worktree-admin-fingerprint'
import type { LostWorkBase } from '../lost-work/lost-work-git'
import { BlockedReadCache } from '../worktree-read-cache'

export type ClashRepoFacts = {
  projectKey: string | null
  base: LostWorkBase | null
  /** 'failed' when the listing failed; [] when there was no base to compare with. */
  worktrees: GitWorktreeInfo[] | 'failed'
}

/** The ref file under the common git dir that holds the base commit, when it is a loose ref. */
function baseRefName(base: LostWorkBase | null): string | null {
  if (!base) {
    return null
  }
  const name = base.ref === base.branch ? `refs/heads/${base.ref}` : `refs/remotes/${base.ref}`
  return isSafeRefName(name) ? name : null
}

async function fileStamp(path: string): Promise<string> {
  return stat(path).then(
    (file) => `${file.mtimeMs}:${file.size}`,
    () => '-'
  )
}

/** Stamps of what the kept answers depend on; null (no reuse) when the repo cannot be read. */
export async function readClashRepoFingerprint(
  repoPath: string,
  baseRef: string | null
): Promise<string | null> {
  const [admin, commonDir] = await Promise.all([
    readRepoWorktreeAdminFingerprint(repoPath),
    resolveGitCommonDirectory(repoPath).catch(() => null)
  ])
  if (!admin || !commonDir) {
    return null
  }
  const files = ['config', 'FETCH_HEAD', ...(baseRef ? [baseRef] : [])]
  const stamps = await Promise.all(files.map((file) => fileStamp(join(commonDir, file))))
  return [admin, ...stamps].join('|')
}

export class ClashRepoFactsCache {
  private readonly reads: BlockedReadCache<ClashRepoFacts>
  /** The base ref each repo's last answer named; the next fingerprint stamps its file too. */
  private readonly baseRefs = new Map<string, string | null>()

  constructor(ttlMs?: number) {
    this.reads = new BlockedReadCache<ClashRepoFacts>(ttlMs)
  }

  read(
    repo: { path: string; defaultBranch?: string },
    nowMs: number,
    ask: () => Promise<ClashRepoFacts>
  ): Promise<ClashRepoFacts> {
    const key = `${repo.path}\u0000${repo.defaultBranch ?? ''}`
    return this.reads.read(
      key,
      nowMs,
      () => readClashRepoFingerprint(repo.path, this.baseRefs.get(key) ?? null),
      async () => {
        const facts = await ask()
        this.baseRefs.set(key, baseRefName(facts.base))
        return facts
      },
      (facts) => facts.worktrees !== 'failed'
    )
  }
}
