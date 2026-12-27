// Command guards (FORK.md, BAD-2085): marks the hook server's replies as Orca's own, so the Claude
// terminal script can tell them from a refusal and from another program on Orca's old port.
import type { ServerResponse } from 'node:http'
import { ORCA_HOOK_REPLY_HEADER } from '../../../shared/fork/command-guards-unanswered'

/** For a post that passed the token check; without it a stranger's post would look accepted. */
export function forkMarkHookReply(res: ServerResponse): void {
  res.setHeader(ORCA_HOOK_REPLY_HEADER, '1')
}
