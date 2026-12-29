// BAD-2142 (FORK.md "A chat is named only from its own process"): which chat each spawn token was given
// to, kept past the chat's next start, so a made-up token can be told from an earlier start's. Only
// hashes are kept: the file must not hand anyone a token to send.
// Keep electron out of this file: orcad loads it.
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { isFileMissing } from '#shared/errors/errno-code'
import { isRecord } from '#shared/validation/record'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'

export const GIVEN_SPAWN_TOKENS_FILE = 'fork-given-spawn-tokens.json'
/** How long a token still names its chat after it was last noted. */
export const GIVEN_TOKEN_KEPT_MS = 30 * 24 * 60 * 60 * 1000
const MAX_KEPT = 10_000

type Given = { chat: string; at: number }
/** By token hash, longest unseen first. */
let given = new Map<string, Given>()
let since = Date.now() - process.uptime() * 1000
let loading: Promise<void> | null = null
let writing: Promise<void> = Promise.resolve()
let writeQueued = false
/** The file was read, or there was none. */
let readable = false

const hashOf = (token: string) => createHash('sha256').update(token).digest('base64url')

function tokensFile(): string | null {
  try {
    return join(getCanonicalUserDataPath(), GIVEN_SPAWN_TOKENS_FILE)
  } catch {
    return null
  }
}

function isGiven(value: unknown): value is Given {
  return isRecord(value) && typeof value.chat === 'string' && Number.isFinite(value.at)
}

async function readKept(): Promise<void> {
  const file = tokensFile()
  let raw: string
  try {
    raw = file ? await readFile(file, 'utf8') : ''
  } catch (error) {
    if (!isFileMissing(error)) {
      // Read again next time: writing now would drop what the file holds.
      console.warn('[session-caller] Could not read which spawn tokens were given out', error)
      loading = null
      return
    }
    raw = ''
  }
  readable = true
  if (!raw) {
    save()
    return
  }
  try {
    const kept: unknown = JSON.parse(raw)
    const entries = isRecord(kept) && isRecord(kept.given) ? Object.entries(kept.given) : []
    const before = entries.filter((entry): entry is [string, Given] => isGiven(entry[1]))
    // What this run gave out while the file was read is newer.
    given = new Map([...before.filter(([hash]) => !given.has(hash)), ...given])
    if (isRecord(kept) && typeof kept.since === 'number' && Number.isFinite(kept.since)) {
      since = kept.since
    }
  } catch (error) {
    console.warn('[session-caller] Could not read which spawn tokens were given out', error)
  }
}

function loaded(): Promise<void> {
  loading ??= readKept()
  return loading
}

/** One write at a time; notes made while it waits go out with it. */
function save(): void {
  const file = tokensFile()
  if (!file || !readable || writeQueued) {
    return
  }
  writeQueued = true
  writing = writing
    .then(async () => {
      writeQueued = false
      const oldest = Date.now() - GIVEN_TOKEN_KEPT_MS
      const kept = [...given].filter(([, { at }]) => at > oldest).slice(-MAX_KEPT)
      given = new Map(kept)
      await mkdir(dirname(file), { recursive: true })
      const temp = `${file}.${process.pid}.tmp`
      const body = JSON.stringify({ version: 1, since, given: Object.fromEntries(kept) })
      await writeFile(temp, `${body}\n`, { mode: 0o600 })
      await rename(temp, file)
    })
    .catch((error: unknown) => {
      console.warn('[session-caller] Could not keep which spawn tokens were given out', error)
    })
}

function note(token: string, chat: string): void {
  const hash = hashOf(token)
  given.delete(hash)
  given.set(hash, { chat, at: Date.now() })
}

/** Upstream hook (the attach that gives a chat's new process its token): notes and returns it. Each
 *  token a live chat holds now is noted again, so its time runs from the last start of any chat then. */
export function forkGiveSpawnToken(
  chat: string,
  token: string,
  store: { listLeaseHolders: () => readonly AgentSessionRecord[] }
): string {
  for (const { sessionId, lease } of store.listLeaseHolders()) {
    const held = lease.ownerProcess?.spawnToken ?? lease.reservedSpawnToken
    if (held) {
      note(held, sessionId)
    }
  }
  note(token, chat)
  void loaded().then(save)
  return token
}

/** The chat `token` was given to at some start, or null when this host keeps no such token. */
export async function forkChatGivenToken(token: string): Promise<string | null> {
  await loaded()
  const found = given.get(hashOf(token))
  return found && found.at > Date.now() - GIVEN_TOKEN_KEPT_MS ? found.chat : null
}

/** When this host began to keep tokens; null once every token of before that would have been dropped. */
export async function forkTokensKeptSince(): Promise<number | null> {
  await loaded()
  return since > Date.now() - GIVEN_TOKEN_KEPT_MS ? since : null
}

/** Tests only: forgets what is in memory, as a restart does, once what was noted is on disk. */
export async function forkRestartGivenSpawnTokens(): Promise<void> {
  await loading
  await writing
  given = new Map()
  since = Date.now() - process.uptime() * 1000
  loading = null
  readable = false
}
