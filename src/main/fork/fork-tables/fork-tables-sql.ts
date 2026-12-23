// Fork tables (BAD-1645): every fork store's SQL by call name, run only in the bots DB worker's
// `fork` store. Main reaches these through fork-tables-client.ts, never by importing them.
import type { ForkTableSql } from './fork-table-sql-call'
import { ROW_COLOR_SQL } from '../bot-row-colors/bot-group-row-colors-sql'
import { COORDINATOR_CHAT_SQL } from '../service-reply/worker-coordinator-sql'
import { SERVICE_MAIL_ROUTE_SQL } from '../service-reply/service-mail-routes-sql'
import { STARTED_BY_BOT_SQL } from '../worker-archive/worker-started-by-bot-sql'
import { PAIRED_BOT_HOMES_SQL } from '../worker-archive/worker-archive-parent-bot-sql'
import { REMOTE_FOLLOW_UP_SQL } from '../remote-follow-ups/remote-follow-ups-sql'
import { TASK_LAUNCH_SQL } from '../agent-profiles/agent-profile-task-sql'
import { PAUSE_ALL_ROOM_HOLD_SQL } from '../pause-all/pause-all-room-hold-sql'
import { HOP_HOLD_SQL } from '../bot-room-hops/bot-room-hop-holds-sql'
import { RETRY_CREW_SQL } from '../worker-retry/retry-crew-sql'

export const FORK_TABLE_SQL: Readonly<Record<string, ForkTableSql>> = {
  // BAD-2067: opening the file is the whole call; the worker then marks it as made.
  'forkTables.opened': () => undefined,
  ...ROW_COLOR_SQL,
  ...COORDINATOR_CHAT_SQL,
  ...SERVICE_MAIL_ROUTE_SQL,
  ...STARTED_BY_BOT_SQL,
  ...PAIRED_BOT_HOMES_SQL,
  ...REMOTE_FOLLOW_UP_SQL,
  ...TASK_LAUNCH_SQL,
  ...PAUSE_ALL_ROOM_HOLD_SQL,
  ...HOP_HOLD_SQL,
  ...RETRY_CREW_SQL
}
