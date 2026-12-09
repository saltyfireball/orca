// Worker archive (BAD-1303, BAD-1375): the paired bot homes tables' SQL, run only in the fork tables
// worker (BAD-1645). Main decides each claim in memory; each call here applies one decision in one
// transaction, in the order main made them.
import type Database from '../../sqlite/sync-database'
import { forkTableExists, type ForkTableSql } from '../fork-tables/fork-table-sql-call'

function ensureTables(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS fork_paired_bot_homes (
      installation_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      bot_name TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (installation_id, workspace_key)
    );
    CREATE TABLE IF NOT EXISTS fork_paired_bot_home_owners (
      installation_id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS fork_paired_bot_home_refusals (
      installation_id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      refused_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
}

function inTransaction(db: Database, apply: () => void): void {
  ensureTables(db)
  db.exec('BEGIN IMMEDIATE')
  try {
    apply()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function homesOf(value: unknown): { workspaceKey: string; name: string }[] {
  return Array.isArray(value)
    ? value.flatMap((home: { workspaceKey?: unknown; name?: unknown }) =>
        typeof home?.workspaceKey === 'string' && typeof home.name === 'string'
          ? [{ workspaceKey: home.workspaceKey, name: home.name }]
          : []
      )
    : []
}

/** One installation's rows of the three tables, as the load reads them all. */
function loadOne(db: Database, installationId: string): unknown {
  const rows = (table: string, columns: string) =>
    forkTableExists(db, table)
      ? db.prepare(`SELECT ${columns} FROM ${table} WHERE installation_id = ?`).all(installationId)
      : []
  return {
    homes: rows('fork_paired_bot_homes', 'installation_id, workspace_key, bot_name'),
    owners: rows('fork_paired_bot_home_owners', 'installation_id, device_id'),
    refusals: rows('fork_paired_bot_home_refusals', 'installation_id, device_id, refused_at')
  }
}

export const PAIRED_BOT_HOMES_SQL: Record<string, ForkTableSql> = {
  'pairedBotHomes.loadOne': (db, [installationId]) => loadOne(db, String(installationId)),
  'pairedBotHomes.load': (db) => ({
    homes: forkTableExists(db, 'fork_paired_bot_homes')
      ? db
          .prepare(
            'SELECT installation_id, workspace_key, bot_name FROM fork_paired_bot_homes ORDER BY rowid'
          )
          .all()
      : [],
    owners: forkTableExists(db, 'fork_paired_bot_home_owners')
      ? db.prepare('SELECT installation_id, device_id FROM fork_paired_bot_home_owners').all()
      : [],
    refusals: forkTableExists(db, 'fork_paired_bot_home_refusals')
      ? db
          .prepare(
            'SELECT installation_id, device_id, refused_at FROM fork_paired_bot_home_refusals'
          )
          .all()
      : []
  }),
  /** The claim's device replaces every home kept for its installation. */
  'pairedBotHomes.record': (db, [installationId, deviceId, homes]) =>
    inTransaction(db, () => {
      const id = String(installationId)
      db.prepare(
        'INSERT OR REPLACE INTO fork_paired_bot_home_owners (installation_id, device_id) VALUES (?, ?)'
      ).run(id, String(deviceId))
      db.prepare('DELETE FROM fork_paired_bot_homes WHERE installation_id = ?').run(id)
      const insert = db.prepare(
        'INSERT OR REPLACE INTO fork_paired_bot_homes (installation_id, workspace_key, bot_name) VALUES (?, ?, ?)'
      )
      for (const home of homesOf(homes)) {
        insert.run(id, home.workspaceKey, home.name)
      }
      db.prepare('DELETE FROM fork_paired_bot_home_refusals WHERE installation_id = ?').run(id)
    }),
  'pairedBotHomes.refuse': (db, [installationId, deviceId, refusedAt]) =>
    inTransaction(db, () => {
      db.prepare(
        'INSERT OR REPLACE INTO fork_paired_bot_home_refusals (installation_id, device_id, refused_at) VALUES (?, ?, ?)'
      ).run(String(installationId), String(deviceId), String(refusedAt))
    }),
  /** The owner's reset: the claim and its refusal go; the homes stay for cleanup. */
  'pairedBotHomes.reset': (db, [installationId]) =>
    inTransaction(db, () => {
      const id = String(installationId)
      db.prepare('DELETE FROM fork_paired_bot_home_owners WHERE installation_id = ?').run(id)
      db.prepare('DELETE FROM fork_paired_bot_home_refusals WHERE installation_id = ?').run(id)
    }),
  /** A removed paired device: the homes it announced, its claims and refusals go. */
  'pairedBotHomes.forgetDevice': (db, [deviceId]) =>
    inTransaction(db, () => {
      const id = String(deviceId)
      db.prepare(
        `DELETE FROM fork_paired_bot_homes WHERE installation_id IN
           (SELECT installation_id FROM fork_paired_bot_home_owners WHERE device_id = ?)`
      ).run(id)
      db.prepare(
        `DELETE FROM fork_paired_bot_home_refusals WHERE device_id = ? OR installation_id IN
           (SELECT installation_id FROM fork_paired_bot_home_owners WHERE device_id = ?)`
      ).run(id, id)
      db.prepare('DELETE FROM fork_paired_bot_home_owners WHERE device_id = ?').run(id)
    })
}
