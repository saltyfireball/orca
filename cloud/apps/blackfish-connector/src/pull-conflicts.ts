// BAD-2300. GitHub sends no event when a pull request stops merging cleanly, so after an event that can
// change that, each pull request a rule follows on this host (github.pr_conflicted, subject=) is read
// as the GitHub App. GitHub works the answer out in the background, so a read that has none yet is
// tried again. A rule hears of a conflict once, and again only after the pull request merged cleanly.
import { z } from 'zod'
import { parseConnectorRef } from '../../../packages/connector-contract/src/action-messages'
import type {
  ConnectorEventTrigger,
  ConnectorTrigger
} from '../../../packages/connector-contract/src/trigger-messages'
import type { Env } from './env'
import type { RoutedEvent } from './events'
import { ActionRefused, githubJson } from './source-calls'

export const PR_CONFLICTED = 'pr_conflicted'

/** Reading a pull request takes the GitHub App's own key. */
export const readsPulls = (env: Env): boolean =>
  Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY)

// How long after the event each read waits; the last one without an answer gives up.
const READ_AFTER_MS = [2_000, 5_000, 10_000, 20_000, 40_000, 80_000]

const PullSchema = z.object({
  state: z.string(),
  mergeable: z.boolean().nullish(),
  html_url: z.string().url().max(2048),
  head: z.object({ sha: z.string().max(64) }),
  base: z.object({ sha: z.string().max(64) })
})

type Read = { repo_id: string; number: number; event: string; tries: number; due_at: number }

export class PullConflicts {
  constructor(
    private readonly sql: SqlStorage,
    private readonly env: Env
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS pull_reads (
      repo_id TEXT NOT NULL,
      number INTEGER NOT NULL,
      event TEXT NOT NULL,
      tries INTEGER NOT NULL DEFAULT 0,
      due_at INTEGER NOT NULL,
      PRIMARY KEY (repo_id, number)
    )`)
    // The rules already told of the conflict a pull request has now.
    sql.exec(`CREATE TABLE IF NOT EXISTS pull_conflicts_told (
      repo_id TEXT NOT NULL,
      number INTEGER NOT NULL,
      rule TEXT NOT NULL,
      PRIMARY KEY (repo_id, number, rule)
    )`)
  }

  /** Plans a read of each followed pull request the event may have changed. */
  note(event: RoutedEvent, triggers: readonly ConnectorTrigger[]): void {
    const repoId = event.container?.id
    if (!event.mergeCheck || !repoId || !readsPulls(this.env)) {
      return
    }
    const wanted = event.mergeCheck.number
    const numbers = new Set(
      triggers.flatMap((trigger) => followedPull(trigger, event.match.in, repoId) ?? [])
    )
    for (const number of numbers) {
      if (wanted !== null && wanted !== number) {
        continue
      }
      this.sql.exec(
        `INSERT INTO pull_reads (repo_id, number, event, tries, due_at) VALUES (?, ?, ?, 0, ?)
         ON CONFLICT (repo_id, number) DO UPDATE SET event = excluded.event, tries = 0, due_at = excluded.due_at`,
        repoId,
        number,
        JSON.stringify(event),
        Date.now() + READ_AFTER_MS[0]!
      )
    }
  }

  /** When the next read is due, or null with none planned. */
  nextAt(): number | null {
    return (
      this.sql.exec<{ at: number | null }>('SELECT MIN(due_at) AS at FROM pull_reads').toArray()[0]
        ?.at ?? null
    )
  }

  /**
   * Reads what is due. `queue` takes a conflict for the rules `isNew` names and answers the ones that
   * got it.
   */
  async readDue(
    queue: (
      event: RoutedEvent,
      isNew: (trigger: ConnectorEventTrigger) => boolean
    ) => ConnectorEventTrigger[]
  ): Promise<void> {
    const due = this.sql
      .exec<Read>('SELECT * FROM pull_reads WHERE due_at <= ? ORDER BY due_at', Date.now())
      .toArray()
    for (const read of due) {
      const event = JSON.parse(read.event) as RoutedEvent
      const pull = await this.read(event, read.number)
      if (pull === null) {
        this.later(read)
        continue
      }
      // Kept when an event planned a newer read of it meanwhile.
      this.sql.exec(
        'DELETE FROM pull_reads WHERE repo_id = ? AND number = ? AND due_at = ?',
        read.repo_id,
        read.number,
        read.due_at
      )
      if (pull === 'clean') {
        this.sql.exec(
          'DELETE FROM pull_conflicts_told WHERE repo_id = ? AND number = ?',
          read.repo_id,
          read.number
        )
        continue
      }
      const told = new Set(
        this.sql
          .exec<{
            rule: string
          }>(
            'SELECT rule FROM pull_conflicts_told WHERE repo_id = ? AND number = ?',
            read.repo_id,
            read.number
          )
          .toArray()
          .map((row) => row.rule)
      )
      for (const trigger of queue(
        conflictEvent(event, read.repo_id, read.number, pull),
        (trigger) => !told.has(ruleKey(trigger))
      )) {
        this.sql.exec(
          'INSERT INTO pull_conflicts_told (repo_id, number, rule) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
          read.repo_id,
          read.number,
          ruleKey(trigger)
        )
      }
    }
  }

  /** The conflict's facts, 'clean' when it merges or is no longer open, null when GitHub can't say yet. */
  private async read(
    event: RoutedEvent,
    number: number
  ): Promise<z.infer<typeof PullSchema> | 'clean' | null> {
    const repo = event.match.in.split('/').map(encodeURIComponent).join('/')
    try {
      const pull = await githubJson(
        this.env,
        event.workspaceId,
        `/repos/${repo}/pulls/${number}`,
        PullSchema
      )
      if (pull.state !== 'open' || pull.mergeable === true) {
        return 'clean'
      }
      return pull.mergeable === false ? pull : null
    } catch (error) {
      return error instanceof ActionRefused ? 'clean' : null
    }
  }

  private later(read: Read): void {
    const wait = READ_AFTER_MS[read.tries + 1]
    if (wait === undefined) {
      console.warn('[blackfish-connector] GitHub did not say whether a pull request merges')
    }
    this.sql.exec(
      wait === undefined
        ? 'DELETE FROM pull_reads WHERE repo_id = ?1 AND number = ?2 AND due_at = ?3'
        : 'UPDATE pull_reads SET tries = tries + 1, due_at = ?4 WHERE repo_id = ?1 AND number = ?2 AND due_at = ?3',
      read.repo_id,
      read.number,
      read.due_at,
      ...(wait === undefined ? [] : [Date.now() + wait])
    )
  }
}

// A rule's id is made from what it says, so two automations can share one.
const ruleKey = (trigger: ConnectorEventTrigger) => `${trigger.automationId} ${trigger.id}`

/** The pull request of this repository a pr_conflicted rule follows, or null. */
function followedPull(trigger: ConnectorTrigger, fullName: string, repoId: string): number | null {
  if (trigger.source !== 'github' || trigger.event !== PR_CONFLICTED || !trigger.subject) {
    return null
  }
  const ref = parseConnectorRef(trigger.subject)
  const [name, plain] = trigger.subject.split('#')
  const number = ref
    ? ref.source === 'github' && ref.containerId === repoId && ref.threadId
    : name?.toLowerCase() === fullName.toLowerCase() && plain
  return number && /^[1-9]\d{0,9}$/.test(number) ? Number(number) : null
}

function conflictEvent(
  event: RoutedEvent,
  repoId: string,
  number: number,
  pull: z.infer<typeof PullSchema>
): RoutedEvent {
  const subject = `${event.match.in}#${number}`
  const place = `github:${event.workspaceId}:${repoId}`
  const { actorId } = event.quote
  return {
    source: 'github',
    workspaceId: event.workspaceId,
    match: {
      source: 'github',
      event: PR_CONFLICTED,
      actorId,
      in: event.match.in,
      inRef: place,
      subject,
      subjectRef: `${place}:${number}`
    },
    quote: {
      // The same two commits conflict once, however many events led here.
      key: `${PR_CONFLICTED}:${repoId}:${number}:${pull.head.sha}:${pull.base.sha}`,
      actorId,
      subject,
      occurredAt: Date.now(),
      place: event.match.in,
      url: pull.html_url
    },
    conversationId: `${event.workspaceId}:${repoId}:${number}`.slice(0, 128),
    ownerUserId: event.ownerUserId,
    // Nobody does a conflict: one the app's own push caused counts too.
    botUserId: ''
  }
}
