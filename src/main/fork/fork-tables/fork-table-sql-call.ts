// Fork tables (BAD-1645): what each store's SQL module shares. Worker side only.
import type Database from '../../sqlite/sync-database'

export type ForkTableSql = (db: Database, args: readonly unknown[]) => unknown

/** Whether the file has `name` yet: a load reads nothing from a table no write has made. */
export function forkTableExists(db: Database, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  )
}
