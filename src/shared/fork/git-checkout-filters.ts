// BAD-1628 (FORK.md): the git Orca runs by itself in a checkout for the removal snapshot and a
// workspace move never starts a clean or process filter that the checkout's own config names. git add runs
// filter.NAME.clean or filter.NAME.process for every path whose attributes name NAME, and both the
// attribute (.gitattributes, .git/info/attributes) and the program (.git/config) are files an agent
// in the checkout can write. A filter set up outside the checkout (git-lfs installs into the global
// config) still runs: its system or global value is replayed over the checkout's.
// BAD-1684: the smudge program too, for the checkouts Orca makes by itself (a snapshot restore's
// git worktree add, a move import's git apply), which write files through it.

/** Lists every config value with its scope, NUL-separated; exits 0 even when nothing is set. */
export const GIT_CONFIG_SCOPED_LIST_ARGS = ['config', '--show-scope', '--null', '--list']

const REPOSITORY_SCOPES = new Set(['local', 'worktree'])
const FILTER_KEY = /^filter\.(.+)\.(clean|smudge|process|required)$/isu

/** The filters the checkout's own config sets anything for. */
export function checkoutFilterNames(scopedList: string): string[] {
  const names = new Set<string>()
  const fields = scopedList.split('\0')
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const match = FILTER_KEY.exec(fields[index + 1].split('\n', 1)[0])
    if (match && REPOSITORY_SCOPES.has(fields[index])) {
      names.add(match[1])
    }
  }
  return [...names]
}

type FilterValues = { clean?: string; smudge?: string; process?: string; required?: string }

/**
 * The `-c` arguments that put back, for each filter the checkout's config sets anything for, the
 * value from outside the checkout: the last system, global or command value, else an empty one.
 * Only the keys the checkout sets are put back: git skips a filter's clean program whenever its
 * process key is set at all, so an empty process is written only over the checkout's own. When no
 * program from outside the checkout would run, `required=false` lets git store the file as it is.
 */
export function checkoutFilterOverrideArgs(scopedList: string): string[] {
  const outside = new Map<string, FilterValues>()
  const touched = new Map<string, Set<keyof FilterValues>>()
  const fields = scopedList.split('\0')
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const entry = fields[index + 1]
    const separator = entry.indexOf('\n')
    const match = FILTER_KEY.exec(separator === -1 ? entry : entry.slice(0, separator))
    if (!match) {
      continue
    }
    const name = match[1]
    const variable = match[2].toLowerCase() as keyof FilterValues
    if (REPOSITORY_SCOPES.has(fields[index])) {
      touched.set(name, (touched.get(name) ?? new Set()).add(variable))
      continue
    }
    const values = outside.get(name) ?? {}
    values[variable] = separator === -1 ? 'true' : entry.slice(separator + 1)
    outside.set(name, values)
  }
  const args: string[] = []
  for (const [name, keys] of touched) {
    // `-c` splits at the first `=`; such a name could not be overridden, so it is refused.
    if (/[=\n]/u.test(name)) {
      throw new Error(
        `The checkout's git config names a filter Orca cannot switch off ("${name.replace(/\s/gu, ' ')}"), so Orca did not run git add there.`
      )
    }
    const values = outside.get(name) ?? {}
    const clean = keys.has('clean') ? (values.clean ?? '') : values.clean
    const smudge = keys.has('smudge') ? (values.smudge ?? '') : values.smudge
    const process = keys.has('process') ? (values.process ?? '') : values.process
    // required covers both ways, so it is kept only when an outside program runs in each.
    const runs = process !== undefined ? process !== '' : Boolean(clean) && Boolean(smudge)
    for (const [key, value] of [
      ['clean', keys.has('clean') ? clean : undefined],
      ['smudge', keys.has('smudge') ? smudge : undefined],
      ['process', keys.has('process') ? process : undefined],
      ['required', runs ? (values.required ?? 'false') : 'false']
    ] as const) {
      if (value !== undefined) {
        args.push('-c', `filter.${name}.${key}=${value}`)
      }
    }
  }
  return args
}

// BAD-1790: since Git 2.54 a config can name a hook (hook.NAME.event, hook.NAME.command), and git runs
// it besides the hooks folder, so an empty core.hooksPath does not stop it.
const HOOK_KEY = /^hook\.(.+)\.[^.]+$/isu

/**
 * `-c hook.NAME.enabled=false` for every hook the checkout's own config names or changes (any
 * hook.NAME key in local or worktree scope). A hook set only outside the checkout still runs. Git
 * before 2.54 ignores the key. Only names are read; a hook's command is never printed.
 */
export function configHookOffArgs(scopedList: string): string[] {
  const names = new Set<string>()
  const fields = scopedList.split('\0')
  for (let index = 0; index + 1 < fields.length; index += 2) {
    if (!REPOSITORY_SCOPES.has(fields[index])) {
      continue
    }
    const entry = fields[index + 1]
    const separator = entry.indexOf('\n')
    const match = HOOK_KEY.exec(separator === -1 ? entry : entry.slice(0, separator))
    if (match) {
      names.add(match[1])
    }
  }
  const args: string[] = []
  for (const name of names) {
    // `-c` splits at the first `=`; such a name could not be switched off, so the command is refused.
    if (/[=\n]/u.test(name)) {
      throw new Error(
        `The checkout's git config names a hook Orca cannot switch off ("${name.replace(/\s/gu, ' ')}"), so Orca did not run git there.`
      )
    }
    args.push('-c', `hook.${name}.enabled=false`)
  }
  return args
}

/**
 * Wraps a git runner so every command it runs in a checkout carries that checkout's overrides, read
 * once per folder. Not only git add: any command that writes an index back (read-tree, write-tree,
 * status) re-hashes racily clean files through their filter. The probe itself runs unwrapped.
 */
export function withCheckoutFiltersOff<O extends { cwd: string }, R>(
  run: (args: string[], options: O) => Promise<R>,
  read: (args: string[], cwd: string) => Promise<string>
): (args: string[], options: O) => Promise<R> {
  const probes = new Map<string, Promise<string[]>>()
  return async (args, options) => {
    let probe = probes.get(options.cwd)
    if (!probe) {
      probe = read(GIT_CONFIG_SCOPED_LIST_ARGS, options.cwd).then(checkoutFilterOverrideArgs)
      probes.set(options.cwd, probe)
    }
    return run([...(await probe), ...args], options)
  }
}

/** Diff options for a diff Orca carries: no external diff program and no textconv driver. */
export const NO_DIFF_PROGRAM_ARGS = ['--no-ext-diff', '--no-textconv']
