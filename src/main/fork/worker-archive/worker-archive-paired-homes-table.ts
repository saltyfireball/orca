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
}

export type PairedBotHomesRefusal = { deviceId: string; refusedAt: string }

type Read = {
  claims: Map<string, { owner: string | null; homes: Map<string, string> }>
  refusals: Map<string, PairedBotHomesRefusal>
}

/** The load call's answer (all installations, or one): the three tables' rows. */
function readAnswer(answer: unknown): Read {
  const tables = (answer ?? {}) as { homes?: unknown; owners?: unknown; refusals?: unknown }
  const read: Read = { claims: new Map(), refusals: new Map() }
  const of = (id: string) => {
    let row = read.claims.get(id)
    if (!row) {
      row = { owner: null, homes: new Map() }
      read.claims.set(id, row)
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
    read.refusals.set(String(row.installation_id), {
      deviceId: String(row.device_id),
      refusedAt: String(row.refused_at)
    })
  }
  return read
}

class PairedBotHomeClaims implements ForkTableMirror {
  readonly loadOp = 'pairedBotHomes.load'
  private readonly rows = new Map<string, PairedBotHomesInstallation>()
  readonly refusals = new Map<string, PairedBotHomesRefusal>()
  /** False until a load landed: a claim decided before then could miss one on disk. */
  loaded = false

  constructor() {
    registerForkTableMirror(this)
  }

  load(answer: unknown): void {
    const read = readAnswer(answer)
    // An installation this process changed before the load landed keeps its own state.
    for (const [id, row] of read.claims) {
      if (!this.rows.has(id)) {
        this.rows.set(id, row)
      }
    }
    for (const [id, refusal] of read.refusals) {
      if (!this.refusals.has(id)) {
        this.refusals.set(id, refusal)
      }
    }
    this.loaded = true
  }

  /** One installation as the file holds it, replacing what memory had. */
  loadOne(installationId: string, answer: unknown): void {
    const read = readAnswer(answer)
    this.restore(installationId, read.claims.get(installationId))
    const refusal = read.refusals.get(installationId)
    if (refusal) {
      this.refusals.set(installationId, refusal)
    } else {
      this.refusals.delete(installationId)
    }
  }

  reset(): void {
    this.rows.clear()
    this.refusals.clear()
    this.loaded = false
  }

  get(installationId: string): PairedBotHomesInstallation | undefined {
    return this.rows.get(installationId)
  }

  set(installationId: string, next: PairedBotHomesInstallation): void {
    this.rows.set(installationId, next)
  }

  /** Puts back what was there (undefined: nothing). */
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
