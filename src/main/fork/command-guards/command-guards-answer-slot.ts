// Command guards (FORK.md, BAD-686): the hook server's way to the guard. The CLI's hook controls
// reach agent-tool-plugin-hooks.ts, so a direct import put the whole guard engine in the CLI's
// startup chunk and every worker that loads it (v1.4.305 merge: profile-index-store went over its
// byte budget). `command-guards-live.ts` fills this slot when it loads, which the app and orcad do
// at start, before any hook post; where it never loads there is no guard to ask.
import type { forkCommandGuardAnswer as LiveAnswer } from './command-guards-live'

type Answer = typeof LiveAnswer

let answer: Answer | null = null

export function installForkCommandGuardAnswer(next: Answer): void {
  answer = next
}

/** The guard's PreToolUse answer, or null when the call goes through (or no guard is loaded). */
export function forkCommandGuardAnswer(...args: Parameters<Answer>): Promise<string | null> {
  return answer ? answer(...args) : Promise.resolve(null)
}
