// BAD-1230: the one line typed into a restored pane's shell for an announced resume command. Each
// argv element is one single-quoted word, so the shell expands nothing in it; `command` skips shell
// functions and aliases, so the program found on PATH (or the absolute path) is what runs.
import { hasUnsafeShellCharacters } from '../../../shared/fork/shell-fence'

const PLAIN_WORD = /^[A-Za-z0-9_./-]+$/

function quoteWord(word: string): string {
  return PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`
}

/** Null for a command this line cannot carry exactly: a backslash (fish reads it inside single
 *  quotes, and Windows shells quote another way), or a control, bidi or invisible character a
 *  person could not read in the confirm. */
export function programResumeLine(argv: readonly string[], cwd: string | null): string | null {
  const words = cwd === null ? argv : [...argv, cwd]
  if (argv.length === 0 || words.some((w) => w.includes('\\') || hasUnsafeShellCharacters(w))) {
    return null
  }
  const run = ['command', ...argv.map(quoteWord)].join(' ')
  // A cwd that is gone fails the cd, so the program does not start somewhere else.
  return cwd === null ? run : `cd ${quoteWord(cwd)} && ${run}`
}

/** What a person's yes is remembered by: the executable as announced, a bare name or its path. */
export function programResumeExecutable(argv: readonly string[]): string {
  return argv[0]
}
