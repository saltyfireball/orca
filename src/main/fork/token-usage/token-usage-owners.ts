// Token usage (FORK.md, BAD-1367): who each Claude session on this machine belongs to, from Orca's
// own records. A chat's session ids come from its record; its bot is the bot whose home it lives
// in. A worker is its newest Dispatch, and belongs to the bot its start named or the bot of the chat
// (or worker) that created it; its item is the bot item that links the Dispatch. A session Orca did
// not start is its bot's when it ran in a bot's home. The databases are read read-only, in the scan
// worker; never imported by main.
import Database from '../../sqlite/sync-database'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import type { ForkTokenUsageRow } from '../../../shared/fork/token-usage'

export type TokenUsageBotFact = {
  name: string
  id: string
  homeWorkspaceKey: string
  homePath: string
}

export type TokenUsageSessionFact = {
  orca: string
  /** The Claude session ids this chat has run under (a /clear starts another). */
  native: string[]
  workspaceId: string | null
  /** A name a person gave the chat. */
  name?: string
}

export type TokenUsageFacts = {
  bots: TokenUsageBotFact[]
  sessions: TokenUsageSessionFact[]
  orchestrationDb: string | null
  botItemsDb: string | null
}

type Dispatch = {
  id: string
  task: string
  assignee: string | null
  creator: string | null
  creatorDispatch: string | null
}

type Item = { number: number; title: string; ownerBotId: string }

export type RemoteDispatchOwner = { bot: string | null; item?: { number: number; title: string } }

const BUSY_TIMEOUT_MS = 5000
const MAX_CHAIN = 12
const TITLE_CHARS = 80

function openReadOnly(path: string | null): Database | null {
  if (!path) {
    return null
  }
  try {
    return new Database(path, { readonly: true, fileMustExist: true, timeout: BUSY_TIMEOUT_MS })
  } catch {
    return null
  }
}

function rows<T>(db: Database | null, sql: string): T[] {
  try {
    return db ? (db.prepare(sql).all() as T[]) : []
  } catch {
    // A table this build or an older host never made.
    return []
  }
}

// oxlint-disable-next-line no-control-regex -- removing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g

function cleanTitle(title: string): string {
  const flat = title.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
  return flat.length > TITLE_CHARS ? `${flat.slice(0, TITLE_CHARS - 3)}...` : flat
}

function normalPath(path: string): string {
  return path.length > 1 ? path.replace(/[\\/]+$/, '') : path
}

function isUnder(path: string, folder: string): boolean {
  const base = normalPath(folder)
  return path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}\\`)
}

export class TokenUsageOwners {
  private readonly byNative = new Map<string, TokenUsageSessionFact>()
  private readonly byOrca = new Map<string, TokenUsageSessionFact>()
  private readonly dispatches = new Map<string, Dispatch>()
  private readonly dispatchOfSession = new Map<string, Dispatch>()
  private readonly dispatchOfFolder: [string, Dispatch][] = []
  private readonly startedByBot = new Map<string, string>()
  private readonly items = new Map<string, Item>()
  private readonly remote: { id: string; creator: string | null }[] = []

  constructor(private readonly facts: TokenUsageFacts) {
    for (const session of facts.sessions) {
      this.byOrca.set(session.orca, session)
      for (const native of session.native) {
        this.byNative.set(native, session)
      }
    }
    const orchestration = openReadOnly(facts.orchestrationDb)
    const items = openReadOnly(facts.botItemsDb)
    try {
      this.readOrchestration(orchestration)
      for (const row of rows<{ ref: string; number: number; title: string; owner: string }>(
        items,
        `SELECT l.ref AS ref, i.number AS number, i.title AS title, i.owner_bot_id AS owner
           FROM item_links l JOIN items i ON i.uid = l.item_uid WHERE l.kind = 'dispatch'`
      )) {
        this.items.set(row.ref, {
          number: row.number,
          title: cleanTitle(row.title),
          ownerBotId: row.owner
        })
      }
    } finally {
      orchestration?.close()
      items?.close()
    }
  }

  private readOrchestration(db: Database | null): void {
    for (const row of rows<{
      id: string
      task: string
      assignee: string | null
      creator: string | null
      creator_dispatch: string | null
    }>(
      db,
      `SELECT id, task_id AS task, assignee_orca_session_id AS assignee,
              creator_orca_session_id AS creator, creator_dispatch_id AS creator_dispatch
         FROM dispatch_contexts ORDER BY rowid`
    )) {
      const dispatch: Dispatch = {
        id: row.id,
        task: row.task,
        assignee: row.assignee,
        creator: row.creator,
        creatorDispatch: row.creator_dispatch
      }
      this.dispatches.set(dispatch.id, dispatch)
      if (dispatch.assignee) {
        // Rows come oldest first, so a session's newest Dispatch wins.
        this.dispatchOfSession.set(dispatch.assignee, dispatch)
      }
    }
    for (const row of rows<{ id: string; worktree: string | null }>(
      db,
      `SELECT dispatch_id AS id, COALESCE(worktree_id, CASE WHEN json_valid(start_options)
              THEN json_extract(start_options, '$.resolvedWorktreeId') END) AS worktree
         FROM worker_dispatches ORDER BY rowid`
    )) {
      const dispatch = this.dispatches.get(row.id)
      const folder = row.worktree ? splitWorktreeIdForFilesystem(row.worktree)?.worktreePath : null
      if (dispatch && folder) {
        this.dispatchOfFolder.unshift([normalPath(folder), dispatch])
      }
    }
    for (const row of rows<{ id: string; bot: string }>(
      db,
      'SELECT dispatch_id AS id, bot_name AS bot FROM fork_worker_started_by_bot'
    )) {
      this.startedByBot.set(row.id, row.bot)
    }
    for (const row of rows<{ id: string; creator: string | null }>(
      db,
      'SELECT dispatch_id AS id, creator_orca_session_id AS creator FROM remote_dispatches'
    )) {
      this.remote.push(row)
    }
  }

  private botOfHomeKey(workspaceId: string | null): string | null {
    return this.facts.bots.find((bot) => bot.homeWorkspaceKey === workspaceId)?.name ?? null
  }

  private botOfFolder(cwd: string | undefined): string | null {
    return cwd ? (this.facts.bots.find((bot) => isUnder(cwd, bot.homePath))?.name ?? null) : null
  }

  private botOfSession(orca: string | null, depth: number): string | null {
    if (!orca || depth > MAX_CHAIN) {
      return null
    }
    const home = this.botOfHomeKey(this.byOrca.get(orca)?.workspaceId ?? null)
    if (home) {
      return home
    }
    const dispatch = this.dispatchOfSession.get(orca)
    return dispatch ? this.botOfDispatch(dispatch, depth + 1) : null
  }

  private botOfDispatch(dispatch: Dispatch, depth: number): string | null {
    if (depth > MAX_CHAIN) {
      return null
    }
    const named = this.startedByBot.get(dispatch.id)
    if (named) {
      return named
    }
    const creator = this.botOfSession(dispatch.creator, depth + 1)
    if (creator) {
      return creator
    }
    const parent = dispatch.creatorDispatch ? this.dispatches.get(dispatch.creatorDispatch) : null
    const fromParent = parent ? this.botOfDispatch(parent, depth + 1) : null
    if (fromParent) {
      return fromParent
    }
    const ownerId = this.items.get(dispatch.id)?.ownerBotId
    return this.facts.bots.find((bot) => bot.id === ownerId)?.name ?? null
  }

  /** The item that links the Dispatch, else the one its creating worker works for. */
  private itemOf(dispatchId: string, creator: string | null, depth = 0): Item | null {
    const item = this.items.get(dispatchId)
    if (item || depth > MAX_CHAIN) {
      return item ?? null
    }
    const parent = creator ? this.dispatchOfSession.get(creator) : undefined
    return parent ? this.itemOf(parent.id, parent.creator, depth + 1) : null
  }

  private workerRow(
    dispatch: Dispatch,
    orca?: string
  ): Omit<ForkTokenUsageRow, 'sessions' | 'models'> {
    const item = this.itemOf(dispatch.id, dispatch.creator)
    return {
      key: dispatch.id,
      kind: 'worker',
      bot: this.botOfDispatch(dispatch, 0),
      ...(orca ? { orcaSessionId: orca } : {}),
      dispatchId: dispatch.id,
      taskId: dispatch.task,
      ...(item ? { item: { number: item.number, title: item.title } } : {})
    }
  }

  /** The row a Claude session's tokens go to (without its counts). */
  ownerOf(native: string, cwd: string | undefined): Omit<ForkTokenUsageRow, 'sessions' | 'models'> {
    const chat = this.byNative.get(native)
    if (chat) {
      const dispatch = this.dispatchOfSession.get(chat.orca)
      if (dispatch) {
        return this.workerRow(dispatch, chat.orca)
      }
      return {
        key: chat.orca,
        kind: 'chat',
        bot: this.botOfSession(chat.orca, 0) ?? this.botOfFolder(cwd),
        orcaSessionId: chat.orca,
        ...(chat.name ? { name: chat.name } : {})
      }
    }
    const folder = cwd ? normalPath(cwd) : null
    const worker = folder ? this.dispatchOfFolder.find(([path]) => path === folder)?.[1] : undefined
    if (worker) {
      // A terminal worker: its session is not a chat record, but it runs in its own workspace.
      return this.workerRow(worker)
    }
    return { key: `session:${native}`, kind: 'other', bot: this.botOfFolder(cwd) }
  }

  /** Workers this machine started on paired servers: their bot and item, by dispatch id. */
  remoteOwners(): Record<string, RemoteDispatchOwner> {
    const owners: Record<string, RemoteDispatchOwner> = {}
    for (const remote of this.remote) {
      const item = this.itemOf(remote.id, remote.creator)
      const ownerId = this.items.get(remote.id)?.ownerBotId
      owners[remote.id] = {
        bot:
          this.botOfSession(remote.creator, 0) ??
          this.facts.bots.find((bot) => bot.id === ownerId)?.name ??
          null,
        ...(item ? { item: { number: item.number, title: item.title } } : {})
      }
    }
    return owners
  }
}
