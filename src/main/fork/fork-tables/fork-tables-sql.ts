// Fork tables (BAD-1645): every fork store's SQL by call name, run only in the bots DB worker's
// `fork` store. Main reaches these through fork-tables-client.ts, never by importing them.
import type { ForkTableSql } from './fork-table-sql-call'
import { ROW_COLOR_SQL } from '../bot-row-colors/bot-group-row-colors-sql'

export const FORK_TABLE_SQL: Readonly<Record<string, ForkTableSql>> = {
  ...ROW_COLOR_SQL
}
