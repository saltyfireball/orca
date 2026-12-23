// Command guards (FORK.md, BAD-2085): marks the hook server's replies as Orca's own, so the Claude
// terminal script can tell them from a refusal and from another program on Orca's old port.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isMatchingAgentHookToken } from '../../../shared/agent-hook-listener/transport/agent-hook-token-check'
import { ORCA_HOOK_REPLY_HEADER } from '../../../shared/fork/command-guards-unanswered'

/** Upstream's token check; every reply to a post that passes it carries the mark. */
export function forkMarkHookReplyForToken(
  req: IncomingMessage,
  res: ServerResponse,
  token: string
): boolean {
  if (!isMatchingAgentHookToken(req.headers['x-orca-agent-hook-token'], token)) {
    return false
  }
  res.setHeader(ORCA_HOOK_REPLY_HEADER, '1')
  return true
}
