// SLRM-2271 (FORK.md "Webhook automations"): the webhooks and their signing secrets, kept out of
// settings (so no settings export carries a secret) in fork-webhooks.json, owner-only file mode.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { writeForkSecureJson } from '../secure-write/fork-secure-write'
import type { ForkWebhookCondition } from '../../../shared/fork/webhooks'

export const WEBHOOKS_FILE = 'fork-webhooks.json'

export type StoredWebhook = {
  id: string
  name: string
  automationId: string
  secret: string
  events: string[]
  when: ForkWebhookCondition[]
  createdAt: number
}

export const WEBHOOK_ID_PATTERN = /^[a-f0-9]{24}$/

function newSecret(): string {
  return `bfwh_${randomBytes(32).toString('hex')}`
}

function valid(entry: unknown): entry is StoredWebhook {
  const hook = entry as Partial<StoredWebhook> | null
  return (
    typeof hook?.id === 'string' &&
    WEBHOOK_ID_PATTERN.test(hook.id) &&
    typeof hook.name === 'string' &&
    typeof hook.automationId === 'string' &&
    typeof hook.secret === 'string' &&
    hook.secret.length >= 32 &&
    Array.isArray(hook.events) &&
    Array.isArray(hook.when)
  )
}

export class WebhookStore {
  private readonly path: string
  private hooks: StoredWebhook[] = []
  /** Changes run one at a time, each from the hooks the one before it left (BAD-1652). */
  private changes: Promise<unknown> = Promise.resolve()
  /** Hooks being rotated or removed: no delivery passes on one until its change has landed. */
  private readonly changing = new Set<string>()

  constructor(userDataPath: string) {
    this.path = join(userDataPath, WEBHOOKS_FILE)
    try {
      const raw = JSON.parse(readFileSync(this.path, 'utf8')) as { hooks?: unknown[] }
      this.hooks = (raw.hooks ?? []).filter(valid)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('[webhooks] Could not read the webhooks file:', error)
      }
    }
  }

  list(): readonly StoredWebhook[] {
    return this.hooks
  }

  /** The hook a delivery names; none while a rotate or remove of it is being written. */
  get(id: string): StoredWebhook | undefined {
    return this.changing.has(id) ? undefined : this.hooks.find((hook) => hook.id === id)
  }

  /** An id, a unique id prefix of 6+ characters, or an exact name. */
  find(target: string): StoredWebhook {
    const matches = this.hooks.filter(
      (hook) =>
        hook.id === target ||
        hook.name === target ||
        (target.length >= 6 && hook.id.startsWith(target))
    )
    if (matches.length !== 1) {
      throw new Error(
        matches.length === 0
          ? `No webhook matches "${target}". Run "orca webhooks list".`
          : `"${target}" matches more than one webhook; use its id.`
      )
    }
    return matches[0]
  }

  /** Answers once the new hook is on disk; its secret is shown only then. */
  add(input: Omit<StoredWebhook, 'id' | 'secret' | 'createdAt'>): Promise<StoredWebhook> {
    return this.change(async () => {
      const hook: StoredWebhook = {
        ...input,
        id: randomBytes(12).toString('hex'),
        secret: newSecret(),
        createdAt: Date.now()
      }
      await this.write([...this.hooks, hook])
      return hook
    })
  }

  /** The old secret stops passing at once; the new one passes once it is on disk. */
  rotate(target: string): Promise<StoredWebhook> {
    return this.change(async () => {
      const hook = { ...this.find(target), secret: newSecret() }
      await this.closedWhile(hook.id, () =>
        this.write(this.hooks.map((entry) => (entry.id === hook.id ? hook : entry)))
      )
      return hook
    })
  }

  /** The hook stops passing at once, and the remove answers once it is gone from disk. */
  remove(target: string): Promise<StoredWebhook> {
    return this.change(async () => {
      const hook = this.find(target)
      await this.closedWhile(hook.id, () =>
        this.write(this.hooks.filter((entry) => entry.id !== hook.id))
      )
      return hook
    })
  }

  private change<T>(run: () => Promise<T>): Promise<T> {
    const next = this.changes.then(run, run)
    this.changes = next.catch(() => undefined)
    return next
  }

  /** A failed write fails the command and puts the hook back as it was (BAD-1652). */
  private async closedWhile(id: string, write: () => Promise<void>): Promise<void> {
    this.changing.add(id)
    try {
      await write()
    } finally {
      this.changing.delete(id)
    }
  }

  // Why: a failed write must fail the command, or a removed hook would still accept deliveries.
  // Memory follows only a write that landed.
  private async write(next: StoredWebhook[]): Promise<void> {
    await writeForkSecureJson(this.path, { version: 1, hooks: next })
    this.hooks = next
  }
}
