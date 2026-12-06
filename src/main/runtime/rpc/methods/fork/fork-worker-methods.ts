// BAD-669: the worker archive and bot chat close methods (and BAD-848's `fork.agent.close`, BAD-1094's
// `fork.agent.stop`, BAD-1266's `fork.chat.continue`, BAD-1508's `fork.agent.restart`), one spread in the registry so that
// upstream file stays small.
import { FORK_AGENT_CLOSE_METHODS } from './fork-agent-close'
import { FORK_AGENT_STOP_METHODS } from './fork-agent-stop'
import { FORK_AGENT_RESTART_METHODS } from './fork-agent-restart'
import { FORK_CHAT_CONTINUE_METHODS } from './fork-chat-continue'
import { FORK_BOT_CHAT_CLEANUP_METHODS } from './fork-bot-chat-cleanup'
import { FORK_BOT_CHAT_CLOSE_METHODS } from './fork-bot-chat-close'
import { FORK_WORKER_CLEANUP_METHODS } from './fork-worker-cleanup'

export const FORK_WORKER_ARCHIVE_METHODS = [
  ...FORK_WORKER_CLEANUP_METHODS,
  ...FORK_BOT_CHAT_CLOSE_METHODS,
  ...FORK_BOT_CHAT_CLEANUP_METHODS,
  ...FORK_AGENT_CLOSE_METHODS,
  ...FORK_AGENT_STOP_METHODS,
  ...FORK_AGENT_RESTART_METHODS,
  ...FORK_CHAT_CONTINUE_METHODS
] as const
