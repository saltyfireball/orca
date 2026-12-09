// Worker archive (BAD-1303, BAD-1375): the paired bot homes, their claims and refusals, in memory by
// installation (BAD-1645). Loaded at the start from the three fork tables; changed only through
// worker-archive-parent-bot.ts, which writes each change through the fork tables queue.
import { registerForkTableMirror, type ForkTableMirror } from '../fork-tables/fork-tables-client'
import { loadedRows } from '../fork-tables/fork-keyed-table'

export type PairedBotHomesInstallation = {
  /** The paired device that holds the claim; null once the owner reset it (its homes stay). */
  owner: string | null
  /** Workspace key to bot name. */
  homes: ReadonlyMap<string, string>
  refusal: { deviceId: string; refusedAt: string } | null
}

class PairedBotHomeClaims implements ForkTableMirror {
  readonly loadOp = 'pairedBotHomes.load'
  private readonly rows = new Map<string, PairedBotHomesInstallation>()

  constructor() {
    registerForkTableMirror(this)
  }

  load(answer: unknown): void {
    const tables = (answer ?? {}) as { homes?: unknown; owners?: unknown; refusals?: unknown }
    const read = new Map<
      string,
      {
        owner: string | null
        homes: Map<string, string>
        refusal: PairedBotHomesInstallation['refusal']
      }
    >()
    const of = (id: string) => {
      let row = read.get(id)
      if (!row) {
        row = { owner: null, homes: new Map(), refusal: null }
        read.set(id, row)
      }
      return row
    }
    for (const row of loadedRows(tables.homes)) {
      of(String(row.installation_id)).homes.set(String(row.workspace_key), String(row.bot_name))
    }
    for (const row of loadedRows(tables.owners)) {
      of(String(row.installation_id)).owner = String(row.device_id)
    }
    for (const row of loadedRows(tables.refusals)) {
      of(String(row.installation_id)).refusal = {
        deviceId: String(row.device_id),
        refusedAt: String(row.refused_at)
      }
    }
    // An installation this process changed before the load landed keeps its own state.
    for (const [id, row] of read) {
      if (!this.rows.has(id)) {
        this.rows.set(id, row)
      }
    }
  }

  reset(): void {
    this.rows.clear()
  }

  get(installationId: string): PairedBotHomesInstallation | undefined {
    return this.rows.get(installationId)
  }

  set(installationId: string, next: PairedBotHomesInstallation): void {
    this.rows.set(installationId, next)
  }

  /** Puts back what was there (undefined: nothing), as a failed write undoes its change. */
  restore(installationId: string, before: PairedBotHomesInstallation | undefined): void {
    if (before) {
      this.rows.set(installationId, before)
    } else {
      this.rows.delete(installationId)
    }
  }

  entries(): IterableIterator<[string, PairedBotHomesInstallation]> {
    return this.rows.entries()
  }
}

export const pairedBotHomeClaims = new PairedBotHomeClaims()
