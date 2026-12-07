// Command guards (FORK.md, BAD-785, BAD-1442, BAD-1480): the answer for a command the shell reader
// could not read. One it gave up on (a wrapper option it does not know, too many wrappers, commands
// or levels) is refused whatever its verb looks like; a syntax slip (a quote left open) is refused
// when a watched verb shows, also after the shell's quotes are taken out, or a variable builds a
// command word.
import type { ShellProblem } from './command-guards-shell'
import type { CommandGuardVerdict } from './command-guards-rules'
import { RISKY_WORD } from './command-guards-words'

/** The watched verb in text the reader could not read: as written, after the shell's quotes and
 *  backslashes are taken out (`'r'm`), or a command word the shell builds from a variable. */
function unreadableVerb(scope: string): string | null {
  const found = RISKY_WORD.exec(scope) ?? RISKY_WORD.exec(scope.replace(/['"\\]/g, ''))
  if (found) {
    return found[2]
  }
  return /(^|[;&|(\n])\s*["']?(\$|`)/.test(scope) ? 'a command word built from a variable' : null
}

/** The unreadable-command refusal for `problem`, or null when it stands. */
export function unreadableVerdict(problem: ShellProblem | null): CommandGuardVerdict | null {
  if (!problem) {
    return null
  }
  const at = `Orca could not read this command: ${problem.why} (at: ${problem.part})`
  if (problem.gaveUp) {
    return {
      allowed: false,
      rule: 'unreadable-command',
      reason: `${at}. A command the guard cannot read is refused, whatever it runs. Reword it: run the command directly, with the options the wrapper documents, and fewer layers.`
    }
  }
  const risky = unreadableVerb(problem.scope)
  return risky
    ? {
        allowed: false,
        rule: 'unreadable-command',
        reason: `${at}, and it uses a verb the guard watches (${risky}). Reword it: close the quote, or put quoted text in a heredoc with a quoted delimiter (<<'EOF') so it is read as data.`
      }
    : null
}
