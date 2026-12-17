// BAD-947: tool-relay grants that outlive an app run, so a chat provider that survives a restart
// (chat survive) keeps its tools. A bot's chat carries a key to Orca's loopback tool relay in its
// env; the provider keeps that env across a restart, so the next run's relay has to recognise it.
//
// What is kept is only a sha256 of each key (the key is 256 random bits, so the hash gives nothing
// back), the owner it was granted to, the folders it reaches, and when it was last used, in a
// private file in the app's data folder. The key itself is never written. A grant ends as it did
// in one run: when its owner is revoked (a deleted bot), and now also after a long time unused.
// The relay's port is kept too, because a running provider holds the relay's address.
// BAD-1647: no synchronous fs. The file is read once, before the relay first listens, and every
// change is written after it through one ordered queue. A revoke or a host MCP drop takes effect in
// memory at once; the relay awaits its write (`forkRelayGrantsSaved`) before it answers, so a crash
// before then has confirmed nothing, and quit waits for the last write.
import { createHash } from 'node:crypto'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import {
  RelayGrants,
  type RelayFolders,
  type RelayGrant
} from '../../bots/tool-relay/bot-tool-relay-grants'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

export const RELAY_GRANTS_FILE = 'fork-bot-relay-grants.json'
/** A key nobody used for this long stops working: its provider is long gone. */
export const RELAY_GRANT_IDLE_MS = 30 * 24 * 60 * 60 * 1000
/** Keys kept per owner: one per app run that still has a provider alive is plenty. */
const MAX_KEYS_PER_OWNER = 8
const MAX_KEYS = 512
const HASH = /^[0-9a-f]{64}$/

const GrantRow = lazyZodSchema(() =>
  z.object({
    hash: z.string().regex(HASH),
    owner: z.string().min(1).max(256),
    folders: z.object({
      bot: z.string().max(4096).optional(),
      host: z.string().max(4096).optional()
    }),
    lastUsed: z.number()
  })
)
const State = lazyZodSchema(() =>
  z.object({
    port: z.number().int().min(0).max(65535).optional(),
    grants: z.array(z.unknown())
  })
)

type Row = z.infer<typeof GrantRow>
export type RelayGrantState = { port: number; grants: Row[] }

/** The file behind the grants; both calls fail soft, so a bad disk never stops the relay. */
export type RelayGrantFile = {
  read(): Promise<RelayGrantState>
  write(state: RelayGrantState): Promise<void>
}

const EMPTY: RelayGrantState = { port: 0, grants: [] }

/**
 * `enabled` is the chat survive setting: with it off nothing is kept, and a file left from a run
 * that had it on is removed, so grants stay in memory only, as before BAD-947.
 */
export function relayGrantFile(path: () => string, enabled: () => boolean): RelayGrantFile {
  return {
    async read() {
      try {
        if (!enabled()) {
          await rm(path(), { force: true })
          return EMPTY
        }
        const parsed = State.safeParse(JSON.parse(await readFile(path(), 'utf8')))
        if (!parsed.success) {
          return EMPTY
        }
        const grants = parsed.data.grants.slice(0, MAX_KEYS).flatMap((row) => {
          const ok = GrantRow.safeParse(row)
          return ok.success ? [ok.data] : []
        })
        return { port: parsed.data.port ?? 0, grants }
      } catch {
        return EMPTY
      }
    },
    async write(state) {
      if (!enabled()) {
        return
      }
      const target = path()
      const temp = `${target}.${process.pid}.tmp`
      try {
        await mkdir(dirname(target), { recursive: true })
        const handle = await open(temp, 'w', 0o600)
        try {
          await handle.writeFile(JSON.stringify(state))
          await handle.sync()
        } finally {
          await handle.close()
        }
        await rename(temp, target)
      } catch (error) {
        await rm(temp, { force: true }).catch(() => {})
        console.warn(
          `[bot-tool-relay] could not save its grants: ${error instanceof Error ? error.message : 'unknown error'}`
        )
      }
    }
  }
}

const hashKey = (token: string): string => createHash('sha256').update(token).digest('hex')

export class PersistedRelayGrants extends RelayGrants {
  private loading: Promise<void> | null = null
  private loaded = false
  private dirty = false
  private port = 0
  private readonly lastUsed = new Map<string, number>()
  /** Owners revoked, or whose host MCP reach ended, before the file was read: its rows obey that. */
  private readonly revokedEarly = new Set<string>()
  private readonly hostDroppedEarly = new Set<string>()
  /** Bumped by `clear`, so a read or write begun before it touches nothing after. */
  private run = 0
  private saving: Promise<void> = Promise.resolve()

  constructor(
    private readonly file: RelayGrantFile,
    private readonly now: () => number = Date.now
  ) {
    super()
  }

  /** Reads the file once per run; the relay awaits it before it listens. */
  private load(): Promise<void> {
    const run = this.run
    this.loading ??= this.file.read().then((state) => {
      if (run === this.run) {
        this.merge(state)
      }
    })
    return this.loading
  }

  private merge(state: RelayGrantState): void {
    this.loaded = true
    this.port ||= state.port
    for (const row of state.grants) {
      if (
        this.now() - row.lastUsed > RELAY_GRANT_IDLE_MS ||
        this.revokedEarly.has(row.owner) ||
        this.grants.has(row.hash)
      ) {
        this.dirty = true
        continue
      }
      // An owner granted again in this run: every earlier key reaches what that launch named.
      const current = this.ownerHashes(row.owner)[0]
      const folders = current
        ? { ...this.grants.get(current)!.folders }
        : this.hostDroppedEarly.has(row.owner)
          ? row.folders.bot
            ? { bot: row.folders.bot }
            : {}
          : row.folders
      this.grants.set(row.hash, { owner: row.owner, folders })
      this.lastUsed.set(row.hash, row.lastUsed)
    }
    this.revokedEarly.clear()
    this.hostDroppedEarly.clear()
  }

  private ownerHashes(owner: string): string[] {
    return [...this.grants].filter(([, grant]) => grant.owner === owner).map(([hash]) => hash)
  }

  private snapshot(): RelayGrantState {
    const grants: Row[] = [...this.grants].map(([hash, grant]) => ({
      hash,
      owner: grant.owner,
      folders: grant.folders,
      lastUsed: this.lastUsed.get(hash) ?? this.now()
    }))
    return { port: this.port, grants }
  }

  /** Writes the grants as they are when the write's turn comes; after the file was read. */
  private save(): Promise<void> {
    const run = this.run
    const now = this.loaded ? this.snapshot() : null
    this.dirty = false
    this.saving = this.saving.then(async () => {
      if (now) {
        return this.file.write(now)
      }
      await this.load()
      if (run === this.run) {
        await this.file.write(this.snapshot())
      }
    })
    return this.saving
  }

  /** Reads the file now, so a kept chat's key is known before the relay first listens. */
  preload(): Promise<void> {
    return this.load()
  }

  /** Resolves once every change so far is on disk (or failed, which is only logged). */
  saved(): Promise<void> {
    return this.saving
  }

  override grant(owner: string, folders: RelayFolders, hostRevocationGeneration?: number): string {
    void this.load()
    // BAD-1384: the generation is how a launch that began before a host MCP revocation is refused.
    const token = super.grant(owner, folders, hostRevocationGeneration)
    const current = hashKey(token)
    const latest = this.grants.get(current)!
    this.lastUsed.set(current, this.now())
    // Every key of the owner from an earlier run reaches what its latest launch named.
    const mine = this.ownerHashes(owner)
    for (const hash of mine) {
      this.grants.set(hash, { owner, folders: { ...latest.folders } })
    }
    const stale = mine
      .filter((hash) => hash !== current)
      .sort((a, b) => (this.lastUsed.get(b) ?? 0) - (this.lastUsed.get(a) ?? 0))
      .slice(MAX_KEYS_PER_OWNER - 1)
    for (const hash of stale) {
      this.grants.delete(hash)
      this.lastUsed.delete(hash)
    }
    void this.save()
    return token
  }

  override of(token: string): RelayGrant | undefined {
    void this.load()
    const hash = hashKey(token)
    const grant = this.grants.get(hash)
    if (grant) {
      this.lastUsed.set(hash, this.now())
      this.dirty = true
    }
    return grant
  }

  /** Host MCP reach ends on every key of the owner, an earlier run's too, and the file keeps it so (BAD-1384). */
  override dropHost(owner: string): void {
    if (!this.loaded) {
      this.hostDroppedEarly.add(owner)
    }
    super.dropHost(owner)
    for (const hash of this.ownerHashes(owner)) {
      const grant = this.grants.get(hash)
      if (grant?.folders.host !== undefined) {
        this.grants.set(hash, {
          owner,
          folders: grant.folders.bot ? { bot: grant.folders.bot } : {}
        })
      }
    }
    void this.save()
  }

  override revoke(owner: string): void {
    if (!this.loaded) {
      this.revokedEarly.add(owner)
    }
    for (const hash of this.ownerHashes(owner)) {
      this.grants.delete(hash)
      this.lastUsed.delete(hash)
    }
    super.revoke(owner)
    void this.save()
  }

  /** The app run ends: the file keeps the grants (the next run reads them), the memory forgets. */
  override clear(): void {
    if (this.loaded && this.dirty) {
      void this.save()
    }
    super.clear()
    this.lastUsed.clear()
    this.revokedEarly.clear()
    this.hostDroppedEarly.clear()
    this.run += 1
    this.loading = null
    this.loaded = false
  }

  /** The port an earlier run used first (a running provider holds its address); else any free one. */
  override listenWith(
    listen: (port: number) => Promise<number>,
    forget: () => void
  ): Promise<number> {
    return this.listenOnKeptPort(listen).catch((error: unknown) => {
      forget()
      throw error
    })
  }

  private async listenOnKeptPort(listen: (port: number) => Promise<number>): Promise<number> {
    await this.load()
    const port = await (this.port ? listen(this.port).catch(() => listen(0)) : listen(0))
    if (port !== this.port) {
      this.port = port
      void this.save()
    }
    return port
  }
}

/** The relay's grants have every change so far on disk; plain in-memory grants have nothing to wait for. */
export function forkRelayGrantsSaved(grants: RelayGrants): Promise<void> {
  return grants instanceof PersistedRelayGrants ? grants.saved() : Promise.resolve()
}
