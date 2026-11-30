import { parseWslUncPath } from '../../shared/file-access/wsl-paths'
import { hasActiveTraceSink } from '../observability/tracer'
import { runWithGitCause, type GitOperationCause } from '../observability/git-operation-cause'
import { peekGitCommonDir } from './repositories/canonical-repo-key'

/** Diagnostics only reuse identity already resolved by a repository owner. */
export function withRepositoryGitCause<T>(
  repoPath: string,
  options: { wslDistro?: string },
  cause: GitOperationCause,
  run: () => Promise<T>
): Promise<T> {
  if (!hasActiveTraceSink()) {
    return run()
  }
  const commonDir = peekGitCommonDir(repoPath, options)
  const distro = process.platform === 'win32' ? parseWslUncPath(repoPath)?.distro : undefined
  const namespace = process.platform !== 'win32' ? 'local' : distro ? `wsl:${distro}` : undefined
  return runWithGitCause(cause, commonDir && namespace ? { namespace, commonDir } : undefined, run)
}

/** A git runner whose every call carries one cause, for features that hand their runner around. */
export function gitRunnerWithCause<A, O extends { cwd: string }, R>(
  cause: GitOperationCause,
  run: (args: A, options: O) => Promise<R>
): (args: A, options: O) => Promise<R> {
  return (args, options) => withRepositoryGitCause(options.cwd, {}, cause, () => run(args, options))
}
