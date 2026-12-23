// Command guards (FORK.md, BAD-2076): the part of Claude Code's POSIX hook script that decides when
// Orca does not answer a PreToolUse post. It refuses a short fixed list (a recursive delete outside
// the workspace and temp folders, and commands that erase a disk) and lets everything else run, so
// an app restart never stops ordinary work. sh and POSIX awk only (BWK, gawk, mawk, busybox); the
// command is read as text, never run. The full rules stay in command-guards-rules.ts.
import { CLAUDE_PRE_TOOL_USE_DECISION } from '../../agent-hooks/tool-events/agent-tool-plugin-hooks'
import { CLAUDE_SHELL_TOOLS } from '../../../shared/fork/command-guards-shell-tools'
import {
  COMMAND_GUARD_FALLBACK_FILE,
  COMMAND_GUARD_UNANSWERED_FILE
} from '../../../shared/fork/command-guards-unanswered'
import { COMMAND_GUARD_UNANSWERED_AWK } from './command-guards-unanswered-awk'

/** The shell function the script calls when its post got no answer. */
export const COMMAND_GUARD_UNANSWERED_CALL = 'orca_guard_unanswered'

const TOOL_PATTERN = CLAUDE_SHELL_TOOLS.flatMap((tool) => [
  `*'"tool_name":"${tool}"'*`,
  `*'"tool_name": "${tool}"'*`
]).join('|')

/** Defines the function: sets `orca_hook_answer` to a deny for a command on the short list. */
export function buildPosixCommandGuardUnansweredLines(): string[] {
  return [
    `${COMMAND_GUARD_UNANSWERED_CALL}() {`,
    // Outside an Orca terminal there is no guard to stand in for.
    `  [ -n "$ORCA_PANE_KEY" ] && [ "$orca_hook_decides" = ${CLAUDE_PRE_TOOL_USE_DECISION} ] || return 0`,
    `  case "$payload" in ${TOOL_PATTERN}) ;; *) return 0 ;; esac`,
    '  orca_guard_dir=',
    '  case "${ORCA_AGENT_HOOK_ENDPOINT:-}" in */*) orca_guard_dir=${ORCA_AGENT_HOOK_ENDPOINT%/*} ;; esac',
    `  orca_guard_why=$(printf '%s' "$payload" | LC_ALL=C ORCA_GUARD_FILE="$orca_guard_dir/${COMMAND_GUARD_FALLBACK_FILE}" ORCA_WORKTREE_ID="$ORCA_WORKTREE_ID" awk '${COMMAND_GUARD_UNANSWERED_AWK}' 2>/dev/null) ||`,
    // No awk that can read it: refuse only what looks like a delete with options.
    `    case "$payload" in *'rm -'*) orca_guard_why='the hook could not read this rm command.' ;; esac`,
    '  orca_guard_did=passed',
    '  if [ -n "$orca_guard_why" ]; then',
    '    orca_guard_did=refused',
    `    orca_hook_answer='{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Blocked by the command guard in the Orca hook, because Orca did not answer: '"$orca_guard_why"' While Orca is not answering, only deletes the hook can see are inside the workspace or a temp folder run, and no disk is erased; every other command still runs. Do not look for a way around it; try again when Orca is running, or tell the user what you wanted to do."}}'`,
    '  fi',
    `  [ ! -d "$orca_guard_dir" ] || { printf '%s %s\\n' "$(date +%s)" "$orca_guard_did" > "$orca_guard_dir/${COMMAND_GUARD_UNANSWERED_FILE}"; } 2>/dev/null`,
    '  return 0',
    '}'
  ]
}
