// BAD-2210: the payload of a kept delivery to the fork's own webhooks, in a user-only file of its own:
// it can hold a token, so it is never in the state file or in run history (as BAD-2166 keeps one).
import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { writeForkSecureFile } from '../secure-write/fork-secure-write'
import { forkWakeLimits } from './wake-limit'

const FOLDER = 'fork-held-wakes'
let folder: string | null = null

export function setForkHeldWakeFolder(stateDirectory: string): void {
  folder = join(stateDirectory, FOLDER)
}

const pathOf = (id: string): string | null =>
  folder !== null && /^[\w-]{1,100}$/.test(id) ? join(folder, `${id}.txt`) : null

/** Keeps a delivery for the chat it could not wake; on disk once it resolves. */
export async function keepForkWebhookWake(
  chat: string,
  delivery: { automationId: string; hookName: string },
  block: string
): Promise<void> {
  const id = randomUUID()
  const path = pathOf(id)
  if (path === null) {
    throw new Error('The folder of held deliveries is not known yet.')
  }
  await writeForkSecureFile(path, block, { durable: true, ownerOnly: true })
  await forkWakeLimits()?.keep(chat, { id, ...delivery })
}

export async function readForkHeldWake(id: string): Promise<string | null> {
  const path = pathOf(id)
  return path === null ? null : await readFile(path, 'utf8').catch(() => null)
}

export async function dropForkHeldWake(id: string): Promise<void> {
  const path = pathOf(id)
  if (path !== null) {
    await rm(path, { force: true }).catch(() => undefined)
  }
}
