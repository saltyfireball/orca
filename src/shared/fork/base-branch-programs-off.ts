// BAD-1820 (FORK.md): upstream's base branch Sync, its Undo and the checked-out fast-forward say
// they never run repository code, and turn hooks off with core.hooksPath=/dev/null alone. Since Git
// 2.54 a checkout's own config can also name a hook (BAD-1790), which that does not reach, and the
// fast-forward's merge also runs the smudge filter and the fsmonitor program the config names.
import {
  GIT_CONFIG_SCOPED_LIST_ARGS,
  checkoutFilterOverrideArgs,
  configHookOffArgs
} from './git-checkout-filters'

type ConfigReader = { exec: (args: string[], cwd: string) => Promise<{ stdout: string }> }

async function scopedConfig(git: ConfigReader, cwd: string): Promise<string | null> {
  try {
    return (await git.exec(GIT_CONFIG_SCOPED_LIST_ARGS, cwd)).stdout
  } catch {
    // Git before 2.26 has no --show-scope (and before 2.54 no config hooks); a config git cannot
    // read fails the command itself the same way.
    return null
  }
}

/** `-c hook.NAME.enabled=false` for each hook the checkout's config names; throws for a name `-c` cannot carry. */
export async function forkConfigHooksOffArgs(git: ConfigReader, cwd: string): Promise<string[]> {
  const listed = await scopedConfig(git, cwd)
  return listed === null ? [] : configHookOffArgs(listed)
}

/** For a git that writes the work tree: no config hook, no fsmonitor, no filter the checkout's config names. */
export async function forkCheckoutProgramsOffArgs(
  git: ConfigReader,
  cwd: string
): Promise<string[]> {
  const listed = await scopedConfig(git, cwd)
  return [
    '-c',
    'core.fsmonitor=false',
    ...(listed === null
      ? []
      : [...checkoutFilterOverrideArgs(listed), ...configHookOffArgs(listed)])
  ]
}
