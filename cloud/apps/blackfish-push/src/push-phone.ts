// One object per phone push token (named by its digest): each host's last Needs-you count, so the
// icon badge is the sum over every desktop the phone is paired with.
import { DurableObject } from 'cloudflare:workers'
import type { Env } from './env'

// A host that stops reporting (unpaired, gone) stops counting after this long.
export const BADGE_COUNT_TTL_MS = 7 * 24 * 60 * 60 * 1000

type Entry = { count: number; at: number }

export class PushPhone extends DurableObject<Env> {
  /** Records `host`'s count and answers the phone's total. */
  async setCount(host: string, count: number, nowMs: number): Promise<number> {
    const entries = await this.ctx.storage.list<Entry>({ prefix: 'host:' })
    let total = 0
    for (const [key, entry] of entries) {
      if (key === `host:${host}`) {
        continue
      }
      if (nowMs - entry.at > BADGE_COUNT_TTL_MS) {
        await this.ctx.storage.delete(key)
        continue
      }
      total += entry.count
    }
    if (count > 0) {
      await this.ctx.storage.put(`host:${host}`, { count, at: nowMs } satisfies Entry)
    } else {
      await this.ctx.storage.delete(`host:${host}`)
    }
    return total + count
  }

  async clear(host: string): Promise<void> {
    await this.ctx.storage.delete(`host:${host}`)
  }
}
