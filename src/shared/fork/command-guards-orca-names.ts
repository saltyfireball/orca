// Command guards (FORK.md, BAD-2279): every name the orca CLI goes by. The rules ask for a command
// named `orca`; it also ships as `orca-ide` (Linux, WSL) and `orca-dev` (dev builds), as `.exe` and
// `.cmd` on Windows, and agents run it by path and as `$ORCA_CLI_COMMAND`. Pure.

import { ASSIGNMENT, baseName, foldedName, plainName } from './command-guards-words'

const LAUNCHER = String.raw`orca(?:-ide|-dev)?(?:\.(?:exe|cmd|mjs))?`
const LAUNCHER_NAME = new RegExp(`^${LAUNCHER}$`)
/** The package's own `bin`, which `node` runs. */
const CLI_ENTRY = /(?:^|[\\/])out[\\/]cli[\\/]index\.js$/
/** A launcher or the variable in an expansion's text; `/srv/orca/tool` only passes through a folder. */
const NAMED_INSIDE = new RegExp(
  String.raw`(?<![\w.-])(?:${LAUNCHER}|ORCA_CLI_COMMAND|orca_cli_command)(?![\w./-])`
)
/** A word that is one expansion: `$X`, `${X:-orca}`, PowerShell's `$env:X`, cmd's `%X%`. */
const WHOLE_VARIABLE = /^(?:\$(?:env:)?\w+|\$\{[\s\S]*\}|%\w+%)$/i
/** ... or a lookup of a program's path: `$(command -v orca-ide)`. */
const WHOLE_LOOKUP = /^(?:\$\(|`)\s*(?:command\s+-[vV]|which|type\s+-[pP])\s[\s\S]*[)`]$/
/** An unquoted or double-quoted `C:\Apps\orca.exe` loses its backslashes to the shell reader. */
const WINDOWS_PATH_END = new RegExp(String.raw`^(?:[a-z]:|[.$~])[^\\/]*${LAUNCHER}$`)

/** The command word starts the orca CLI, under any name it has. */
export function isOrcaCli(word: string): boolean {
  if (WHOLE_VARIABLE.test(word) || WHOLE_LOOKUP.test(word)) {
    return NAMED_INSIDE.test(foldedName(word))
  }
  return (
    LAUNCHER_NAME.test(baseName(word)) ||
    CLI_ENTRY.test(word) ||
    (process.platform === 'win32' && WINDOWS_PATH_END.test(foldedName(word)))
  )
}

/** The name the rules know a command word by: `grm` is `rm`, `$ORCA_CLI_COMMAND` is `orca`. */
export const ruledName = (word: string): string =>
  isOrcaCli(word) ? 'orca' : plainName(baseName(word))

/** The word is `$NAME` or `${NAME}` of a variable set to the CLI. */
export function isOrcaVariable(known: ReadonlySet<string>, word: string): boolean {
  const name = /^\$(?:(\w+)|\{(\w+)\})$/.exec(word)
  return name !== null && known.has(name[1] ?? name[2])
}

const DECLARES = new Set(['export', 'readonly', 'local', 'declare', 'typeset'])

/** Notes the variables a command sets to the CLI (`ORCA="${ORCA_CLI_COMMAND:-orca}"`). One set in a
 *  branch or a subshell counts too: the reader cannot tell whether it ran. */
export function noteOrcaVariables(known: Set<string>, words: readonly string[]): void {
  const declares = DECLARES.has(words[0] ?? '')
  if (!declares && !words.every((word) => ASSIGNMENT.test(word))) {
    return
  }
  for (const word of words.filter((entry) => ASSIGNMENT.test(entry))) {
    const eq = word.indexOf('=')
    const value = word.slice(eq + 1)
    if (isOrcaCli(value) || isOrcaVariable(known, value)) {
      known.add(word.slice(0, eq))
    }
  }
}
