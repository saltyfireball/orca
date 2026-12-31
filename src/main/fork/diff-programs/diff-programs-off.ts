// BAD-2306 (FORK.md "Opening a diff runs no program the checkout's own config names"): `git cat-file
// --textconv` and `--filters` start diff.NAME.textconv and filter.NAME.smudge, and both the program
// (.git/config) and its trigger (.gitattributes) are files an agent in the checkout can write.
import {
  GIT_CONFIG_SCOPED_LIST_ARGS,
  checkoutFilterOverrideArgs,
  configHookOffArgs
} from '#shared/fork/git-checkout-filters'
import type { Repo } from '#shared/repository/repo-types'
import { canUseRepoWideTrust } from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../git/command-runner/git-runtime-options'
import type { forkSettleRepoTrust } from '../repo-trust-identity/repo-trust-identity'

const REPOSITORY_SCOPES = new Set(['local', 'worktree'])
const TEXTCONV_KEY = /^diff\.(.+)\.textconv$/su

type TextconvDriver = { outside?: string; checkout: boolean }

/** Each driver's last system, global or command program, and whether the checkout names one too. */
function textconvDrivers(scopedList: string): Map<string, TextconvDriver> {
  const drivers = new Map<string, TextconvDriver>()
  const fields = scopedList.split('\0')
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const entry = fields[index + 1]
    const separator = entry.indexOf('\n')
    const name = TEXTCONV_KEY.exec(separator === -1 ? entry : entry.slice(0, separator))?.[1]
    if (name === undefined) {
      continue
    }
    const driver = drivers.get(name) ?? { checkout: false }
    if (REPOSITORY_SCOPES.has(fields[index])) {
      driver.checkout = true
    } else {
      driver.outside = separator === -1 ? '' : entry.slice(separator + 1).trim()
    }
    drivers.set(name, driver)
  }
  return drivers
}

async function readScopedConfig(worktreePath: string, options: GitRuntimeOptions): Promise<string> {
  const readOptions = gitReadOptionsForWorktree(worktreePath, options)
  return (await gitExecFileAsync(GIT_CONFIG_SCOPED_LIST_ARGS, readOptions)).stdout
}

/** Whether a diff may run `driver`: it is set up outside the checkout, or the project is trusted. */
export async function forkTextconvAllowed(
  worktreePath: string,
  driver: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  if (await options.forkCheckoutTrusted?.()) {
    return true
  }
  return Boolean(
    textconvDrivers(await readScopedConfig(worktreePath, options)).get(driver)?.outside
  )
}

/**
 * The `-c` arguments that keep the checkout's own programs out of a diff's git, putting back those
 * from outside it; none in a trusted project. Throws when a name cannot be switched off.
 */
export async function forkDiffProgramArgs(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<string[]> {
  if (await options.forkCheckoutTrusted?.()) {
    return []
  }
  const scoped = await readScopedConfig(worktreePath, options)
  // A cached textconv writes a ref, which runs hooks.
  const args = ['-c', 'core.hooksPath=/dev/null', ...configHookOffArgs(scoped)]
  args.push(...checkoutFilterOverrideArgs(scoped))
  for (const [name, { outside, checkout }] of textconvDrivers(scoped)) {
    if (!checkout) {
      continue
    }
    // `-c` splits at the first `=`, so such a name would keep the checkout's program.
    if (name.includes('=')) {
      throw new Error('A diff driver of this checkout cannot be switched off.')
    }
    // `false` fails, and a conversion that fails shows the stored text.
    args.push('-c', `diff.${name}.textconv=${outside || 'false'}`)
  }
  return args
}

type TrustStore = Parameters<typeof forkSettleRepoTrust>[0]

/** The git options of a diff in `repo`: whether a person set the project to Always trust. */
export function forkWithCheckoutTrust<Options extends GitRuntimeOptions>(
  store: TrustStore,
  repo: Repo | undefined,
  options: Options
): Options & Pick<GitRuntimeOptions, 'forkCheckoutTrusted'> {
  return {
    ...options,
    forkCheckoutTrusted: async () => {
      if (!repo) {
        return false
      }
      try {
        const [{ forkSettleRepoTrust }, { getCommittedStoreTrustedOrcaHooks }] = await Promise.all([
          import('../repo-trust-identity/repo-trust-identity'),
          import('../../runtime/client/mutate-trusted-orca-hooks')
        ])
        return (
          !(await forkSettleRepoTrust(store, repo)) &&
          canUseRepoWideTrust(getCommittedStoreTrustedOrcaHooks(store), store.getRepos(), repo.id)
        )
      } catch {
        return false
      }
    }
  }
}
