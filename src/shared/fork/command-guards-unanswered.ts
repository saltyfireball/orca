// Command guards (FORK.md, BAD-2076): what the terminal hook script does when Orca does not answer.
// Two small files beside the hook endpoint file: one the host writes for the script (what the
// settings allow), one the script writes for the host (when a check last went unanswered). Pure.
import type { CommandGuardConfig, CommandGuardRuleId } from './command-guards'

/** Written by the host: `off`, `allow <project id>` and `root <folder>` lines the script obeys. */
export const COMMAND_GUARD_FALLBACK_FILE = 'fork-command-guard-fallback'
/** Written by the script: `<epoch seconds> refused|passed` of the last check Orca did not answer. */
export const COMMAND_GUARD_UNANSWERED_FILE = 'fork-command-guard-unanswered'

/** BAD-2085: on every reply of the hook server to a post with its own token, so the script can tell
 *  Orca's answer from a refusal or from another program on Orca's old port. */
export const ORCA_HOOK_REPLY_HEADER = 'x-orca-hook-reply'

export const COMMAND_GUARD_UNANSWERED_FILES = [
  COMMAND_GUARD_FALLBACK_FILE,
  COMMAND_GUARD_UNANSWERED_FILE
]

export type CommandGuardUnanswered = {
  at: number
  /** The hook script refused the command itself; false when it let the command run. */
  refused: boolean
}

export function parseCommandGuardUnanswered(text: string): CommandGuardUnanswered | null {
  const match = /^(\d{1,12}) (refused|passed)\s*$/.exec(text)
  return match ? { at: Number(match[1]) * 1000, refused: match[2] === 'refused' } : null
}

const DELETE_RULE: CommandGuardRuleId = 'delete-outside-workspace'

/** What the settings allow, for the script to obey while Orca does not answer. */
export function commandGuardFallbackLines(
  config: CommandGuardConfig,
  tempRoots: readonly string[]
): string[] {
  if (!config.enabled || config.disabled.has(DELETE_RULE)) {
    return ['off']
  }
  const allowed = Object.entries(config.projectAllowed).filter(([, rules]) =>
    rules.has(DELETE_RULE)
  )
  const roots = [...config.deleteRoots, ...(config.allowTempDeletes ? tempRoots : [])]
  return [...allowed.map(([id]) => `allow ${id}`), ...roots.map((root) => `root ${root}`)].filter(
    (line) => !/[\r\n]/.test(line)
  )
}
