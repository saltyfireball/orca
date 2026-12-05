// Fleet view (BAD-1503, FORK.md): questions a bot sent another bot for the owner (the request's asked
// by names the owner) that have no outcome yet, so no reply answered them, on this host.
import { parseOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import {
  FLEET_OWNER_REQUESTS_MAX,
  FLEET_WINDOW_DAYS,
  type FleetOwnerRequest
} from '../../../shared/fork/fleet-wire'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { BotRequestRow } from '../../runtime/orchestration/db/bot-requests/bot-request-store'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { botRequestSenderName, type BotRequestRecord } from '../../bots/bot-request-view'

const TEXT_MAX = 400

function sqliteTime(value: string): number {
  return Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)
}

function recordOf(row: BotRequestRow): BotRequestRecord | null {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only sendBotRequest writes this column, from a BotRequestRecord.
    return JSON.parse(row.record) as BotRequestRecord
  } catch {
    return null
  }
}

function forOwner(record: BotRequestRecord): boolean {
  return (record.askedBy ?? record.askers).some((asker) => asker.kind === 'owner')
}

export function openOwnerBotRequests(
  db: OrchestrationDb,
  days = FLEET_WINDOW_DAYS
): FleetOwnerRequest[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects bot_requests columns, as BotRequestRow names them.
  const rows = db.db
    .prepare(
      `SELECT r.* FROM bot_requests r
       LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
       WHERE r.purpose = 'question' AND o.message_id IS NULL
         AND r.created_at >= datetime('now', ?)
       ORDER BY r.created_at DESC LIMIT ?`
    )
    .all(`-${days} days`, FLEET_OWNER_REQUESTS_MAX * 4) as BotRequestRow[]
  return rows
    .flatMap((row): FleetOwnerRequest[] => {
      const record = recordOf(row)
      const message = record && forOwner(record) ? db.getMessageById(row.message_id) : undefined
      if (!record || !message) {
        return []
      }
      const text = message.body.trim()
      return [
        {
          id: message.id,
          from: botRequestSenderName(record, message.from_handle),
          to: record.toBotName,
          subject: message.subject,
          text: text.length > TEXT_MAX ? `${sliceAtCodeUnitLimit(text, TEXT_MAX - 1)}…` : text,
          at: sqliteTime(row.created_at),
          chat: parseOrcaSessionAddress(message.to_handle)
        }
      ]
    })
    .slice(0, FLEET_OWNER_REQUESTS_MAX)
}
