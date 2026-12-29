// FORK.md "Workspace creation for an agent runs no repository programs" (BAD-1720): a worker start's
// new workspace, and a move's target, are checked out with no hook and no filter program the
// repository's own config names, unless the person trusts the project ("Always trust" of its hooks).
// Both the program (.git/config, .git/hooks) and its trigger (.gitattributes on the base) are files
// an agent can write, and the create runs with no person watching.
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtempSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  GIT_CONFIG_SCOPED_LIST_ARGS,
  checkoutFilterOverrideArgs,
  configHookOffArgs
} from '../../../shared/fork/git-checkout-filters'
import { canUseRepoWideTrust } from '../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { PersistedTrustedOrcaHooks } from '../../../shared/workspace-setup/orca-yaml-hook-types'

type Scope = { hooksPath: string; probes: Map<string, Promise<string[]>> }

const scope = new AsyncLocalStorage<Scope>()

/** Whether git in this create runs with the repository's programs off (it also skips prepared checkouts). */
export function forkRepoProgramsOffActive(): boolean {
  return scope.getStore() !== undefined
}

type TrustReader = {
  parts: {
    commands: { getCommittedTrustedOrcaHooks: () => PersistedTrustedOrcaHooks }
    catalog: { listRepos: () => readonly { id: string }[] }
  }
}

/** The person's "Always trust" of the project's hooks on this host; anything else is untrusted. */
function forkRepoTrusted(runtime: TrustReader, repo: { id: string }): boolean {
  try {
    return canUseRepoWideTrust(
      runtime.parts.commands.getCommittedTrustedOrcaHooks(),
      runtime.parts.catalog.listRepos(),
      repo.id
    )
  } catch {
    return false
  }
}

/** Runs a create with the repository's programs off when it asks for that and the project is untrusted. */
export async function forkCreateWithRepoProgramsOff<P extends { id: string }, T>(
  args: { forkRepoProgramsOff?: true },
  runtime: TrustReader,
  repo: P,
  inProject: (repo: P, create: () => Promise<T>) => Promise<T>,
  create: () => Promise<T>
): Promise<T> {
  const run = (): Promise<T> => inProject(repo, create)
  if (args.forkRepoProgramsOff !== true || scope.getStore() || forkRepoTrusted(runtime, repo)) {
    return run()
  }
  // An empty folder of Orca's own: git finds no hook there, in the checkout or a submodule.
  const hooksPath = mkdtempSync(join(tmpdir(), 'orca-no-hooks-'))
  try {
    return await scope.run({ hooksPath, probes: new Map() }, run)
  } finally {
    try {
      // Nothing writes into it, so a plain rmdir is enough.
      rmdirSync(hooksPath)
    } catch {}
  }
}

type GitRun<O, R> = (args: string[], options: O) => Promise<R>

/**
 * Runs one git command; in the scope, with no hooks (the folder's or the config's), no fsmonitor,
 * no submodule recursion (a submodule's own config is not probed), and every filter the checkout's config sets replaced by the
 * system or global one (git-lfs still runs). The config probe, once per folder, runs unwrapped.
 */
export function forkGitWithRepoProgramsOff<
  O extends { cwd: string; wslDistro?: string; env?: NodeJS.ProcessEnv },
  R extends { stdout: string }
>(args: string[], options: O, run: GitRun<O, R>): Promise<R> {
  const active = scope.getStore()
  if (!active) {
    return run(args, options)
  }
  let filters = active.probes.get(options.cwd)
  if (!filters) {
    const probeOptions = {
      cwd: options.cwd,
      ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
      ...(options.env ? { env: options.env } : {})
    } as O
    // A config git cannot read fails the command itself the same way, so the probe's error is not ours to raise.
    filters = run(GIT_CONFIG_SCOPED_LIST_ARGS, probeOptions).then(
      // BAD-1790: and every hook the checkout's config names (Git 2.54), which core.hooksPath does not reach.
      (listed) => [
        ...checkoutFilterOverrideArgs(listed.stdout),
        ...configHookOffArgs(listed.stdout)
      ],
      () => []
    )
    active.probes.set(options.cwd, filters)
  }
  return filters.then((filterArgs) =>
    run(
      [
        '-c',
        `core.hooksPath=${active.hooksPath}`,
        '-c',
        'core.fsmonitor=false',
        '-c',
        'submodule.recurse=false',
        ...filterArgs,
        ...args
      ],
      options
    )
  )
}
