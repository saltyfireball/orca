// `orca bot set|show` (BAD-635, BAD-1318) and `orca deputy` (BAD-1505) load as one handler group, so
// fork-handler-groups.ts stays under its line budget.
import type { CommandHandler } from '../dispatch/dispatch'
import { FORK_BOT_SET_HANDLERS } from './bot-set-handlers'
import { FORK_DEPUTY_HANDLERS } from './deputy-handlers'

export const FORK_BOT_SET_DEPUTY_HANDLERS: Record<string, CommandHandler> = {
  ...FORK_BOT_SET_HANDLERS,
  ...FORK_DEPUTY_HANDLERS
}
