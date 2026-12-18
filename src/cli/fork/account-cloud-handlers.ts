// SLRM-1503 `orca account` and BAD-1957 `orca cloud invite`, loaded as one handler group.
import type { CommandHandler } from '../dispatch/dispatch'
import { FORK_ACCOUNT_MOVE_HANDLERS } from './account-move-handlers'
import { FORK_CLOUD_INVITE_HANDLERS } from './cloud-invite-handlers'

export const FORK_ACCOUNT_CLOUD_HANDLERS: Record<string, CommandHandler> = {
  ...FORK_ACCOUNT_MOVE_HANDLERS,
  ...FORK_CLOUD_INVITE_HANDLERS
}
