// BAD-2358: a made-up data folder, written through the app's own stores, with SECRET in every place a
// credential can be and words of its own in every part a backup keeps.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import Database from '../../sqlite/sync-database'
import { migrateBotItems } from '../../bots/items/bot-items-schema'
import { openJournalDomainDatabase } from '../../native-chat/agent-session-journal/database/journal-domain-database'
import { openWritableProfileStateDatabase } from '../../persistence/profile-state/database/profile-state-database'
import { importProfileStateJson } from '../../persistence/profile-state/documents/profile-state-documents'
import { liveChatDatabase, liveItemDatabase } from './state-backup-layout'
import type { StateBackupJob } from './state-backup-write'
import { newBackupKey } from './state-backup-file'

export const SECRET = 'sekrit-7f3a'
export const UPLOAD = '11111111-2222-4333-8444-555555555555'
export const PROFILE = 'local-default'

export const profileDatabase = (data: string): string =>
  join(data, 'profiles', PROFILE, 'profile-state.db')

export function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

export function emptyDataFolder(name: string, state: Record<string, unknown> = {}): string {
  const data = mkdtempSync(join(tmpdir(), `orca-state-${name}-`))
  write(
    join(data, 'orca-profile-index.json'),
    JSON.stringify({ activeProfileId: PROFILE, profiles: [{ id: PROFILE }] })
  )
  const opened = openWritableProfileStateDatabase(profileDatabase(data), PROFILE)
  importProfileStateJson(opened.db, JSON.stringify({ schemaVersion: 1, settings: {}, ...state }))
  opened.db.close()
  return data
}

function addChat(data: string, text: string): void {
  const { db } = openJournalDomainDatabase(liveChatDatabase(data))
  const insert = (table: string, row: Record<string, string | number>): void => {
    db.prepare(
      `INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row)
        .map(() => '?')
        .join(',')})`
    ).run(...Object.values(row))
  }
  const lease = { claimStatus: 'live', runtimeFence: 3, reservedSpawnToken: SECRET }
  insert('agent_session_records', {
    session_id: 'chat-1',
    record_json: JSON.stringify({
      sessionId: 'chat-1',
      conversationName: 'Plan the launch',
      lease: { ...lease, ownerProcess: { pid: 7, spawnToken: SECRET } }
    })
  })
  insert('journal_items', {
    session_id: 'chat-1',
    epoch: 'e1',
    item_id: 'i1',
    ordinal: 0,
    revision: 1,
    sequence: 1,
    sequence_index: 0,
    owner_fence: 1,
    payload_json: JSON.stringify({ text })
  })
  insert('agent_session_store_meta', { key: 'chat.deleted:chat-0', value: '1' })
  insert('agent_session_store_meta', { key: 'some.future.key', value: SECRET })
  insert('agent_session_retired_claim_keys', { key_id: SECRET, retired_at: 1 })
  db.close()
}

/** A used computer: a chat, a bot with an item, an automation, settings, sign-ins. */
export function usedDataFolder(): string {
  const data = emptyDataFolder('used', {
    repos: [{ id: 'r1', path: '/work/rocket', displayName: 'rocket' }],
    automations: [{ id: 'a1', name: 'Morning report' }],
    bots: [{ id: 'b1', name: 'Ranger', folder: 'ranger' }],
    botShares: { b1: { shares: [{ code: SECRET }] } },
    sshPtyConsumerRecoveries: [{ targetId: 't', ownerLease: SECRET }],
    workspaceSession: { screen: SECRET },
    someFutureDomain: SECRET,
    settings: {
      theme: 'dark',
      opencodeSessionCookie: SECRET,
      agentDefaultEnv: { claude: { API_KEY: SECRET } },
      someFutureSetting: SECRET
    },
    ui: { sidebarWidth: 321, browserKagiSessionLink: SECRET }
  })
  addChat(data, 'the rocket leaves at noon')
  const items = new Database(liveItemDatabase(data))
  migrateBotItems(items)
  items
    .prepare(
      `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, title, status, version,
        last_event_id, last_activity_at, created_at, updated_at)
       VALUES ('u1', 1, 'b1', 'chat-1', 'chat', 'Book the pad', 'planned', 1, 1, 1, 1, 1)`
    )
    .run()
  items.close()
  const home = join(data, 'bots', 'ranger')
  write(join(home, 'SOUL.md'), 'Careful and brief')
  write(join(home, 'memory', 'pad.md'), 'The pad is in the north')
  write(join(home, '.env'), SECRET)
  write(join(home, 'notes', 'draft.md'), SECRET)
  write(join(data, 'agent-session-attachments', UPLOAD, 'photo.png'), 'a picture')
  for (const name of ['orca-devices.json', 'orca-e2ee-keypair.json', 'orca-environments.json']) {
    write(join(data, name), JSON.stringify({ token: SECRET }))
  }
  return data
}

export function backupJob(
  data: string,
  folder: string,
  rest: Partial<StateBackupJob> = {}
): StateBackupJob {
  return {
    userDataPath: data,
    profileId: PROFILE,
    profileDatabase: profileDatabase(data),
    botsRoot: join(data, 'bots'),
    appVersion: '1.0.0',
    folder,
    keep: 3,
    key: newBackupKey(),
    installId: 'this-install',
    now: Date.UTC(2026, 10, 20, 12),
    ...rest
  }
}
