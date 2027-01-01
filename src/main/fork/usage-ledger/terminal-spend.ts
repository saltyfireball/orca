// BAD-679 (FORK.md "Spend caps for every agent"): the spend of terminal agents, read from the
// transcript file each agent names in its hook posts (Claude Code and Codex) and fed to the usage
// ledger under the pane key. Only usage from after `notBefore` (when Orca began watching) counts,
// so an agent resumed from a long transcript is not paused for what it spent last week. Claude
// writes each sub-agent to a file of its own beside the session's: those count too (BAD-2371).
import { isAbsolute } from 'node:path'
import type { ForkUsageTokens } from '../../../shared/fork/usage-ledger'
import { listSubagentLogs } from '../token-usage/session-logs'
import {
  CodexRolloutReader,
  parseClaudeTranscriptRow,
  readTranscriptRows,
  type ClaudeTranscriptCall
} from './transcript-usage'

export type TerminalSpendSink = {
  /** `counted`: what was already passed on of this call. */
  call: (
    id: string,
    agent: string,
    call: ClaudeTranscriptCall['call'],
    counted?: ForkUsageTokens
  ) => boolean
  delta: (id: string, agent: string, model: string | null, delta: ForkUsageTokens) => boolean
}

type Log = { path: string; offset: number }

type Watched = Log & {
  agent: 'claude' | 'codex'
  /** Claude: its sub-agents' files by path. */
  subagents: Map<string, Log>
  /** Claude: each message counted, by id. A forked sub-agent's file copies earlier ones. */
  calls: Map<string, { path: string; usage: ForkUsageTokens }>
  codex: CodexRolloutReader | null
}

const MAX_PATH = 1000
const MAX_WATCHED = 500

/** A transcript path a hook post names: absolute, a .jsonl file, no control characters. */
export function terminalTranscriptPath(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length <= MAX_PATH &&
    value.endsWith('.jsonl') &&
    isAbsolute(value) &&
    // oxlint-disable-next-line no-control-regex -- refusing control characters is the point
    !/[\x00-\x1f]/.test(value)
    ? value
    : null
}

/** A message's rows repeat its usage; the highest of each count is the message's. */
function highestUsage(usage: ForkUsageTokens, before?: ForkUsageTokens): ForkUsageTokens {
  return before
    ? {
        inputTokens: Math.max(usage.inputTokens, before.inputTokens),
        outputTokens: Math.max(usage.outputTokens, before.outputTokens),
        cacheReadTokens: Math.max(usage.cacheReadTokens, before.cacheReadTokens),
        cacheWriteTokens: Math.max(usage.cacheWriteTokens, before.cacheWriteTokens),
        cacheWrite1hTokens: Math.max(usage.cacheWrite1hTokens, before.cacheWrite1hTokens)
      }
    : usage
}

export class TerminalSpendTracker {
  private readonly watched = new Map<string, Watched>()

  constructor(
    private readonly sink: TerminalSpendSink,
    private readonly notBefore: number
  ) {}

  /** A terminal agent named its transcript; a new path (a new conversation) starts over. */
  note(id: string, agent: string, path: unknown): void {
    const file = terminalTranscriptPath(path)
    if ((agent !== 'claude' && agent !== 'codex') || !file) {
      return
    }
    const known = this.watched.get(id)
    if (known?.path === file && known.agent === agent) {
      return
    }
    if (!known && this.watched.size >= MAX_WATCHED) {
      return
    }
    this.watched.set(id, {
      path: file,
      agent,
      offset: 0,
      subagents: new Map(),
      calls: new Map(),
      codex: agent === 'codex' ? new CodexRolloutReader() : null
    })
  }

  has(id: string): boolean {
    return this.watched.has(id)
  }

  ids(): string[] {
    return [...this.watched.keys()]
  }

  forget(id: string): void {
    this.watched.delete(id)
  }

  /** Reads what the transcript, and a Claude's sub-agents' files, gained and feeds the ledger; true when any spend was added. */
  async read(id: string): Promise<boolean> {
    const watch = this.watched.get(id)
    if (!watch) {
      return false
    }
    let added = await this.readLog(id, watch, watch)
    if (watch.agent === 'claude') {
      for (const { path, size } of await listSubagentLogs(watch.path, this.notBefore)) {
        const log = watch.subagents.get(path) ?? { path, offset: 0 }
        watch.subagents.set(path, log)
        if (size !== log.offset) {
          added = (await this.readLog(id, watch, log)) || added
        }
      }
    }
    return added
  }

  private async readLog(id: string, watch: Watched, log: Log): Promise<boolean> {
    let added = false
    for (;;) {
      const chunk = await readTranscriptRows(log.path, log.offset)
      log.offset = chunk.offset
      for (const line of chunk.lines) {
        added = this.feed(id, watch, log.path, line) || added
      }
      if (chunk.lines.length === 0) {
        return added
      }
    }
  }

  private feed(id: string, watch: Watched, path: string, line: string): boolean {
    if (watch.codex) {
      const growth = watch.codex.row(line, this.notBefore)
      return growth ? this.sink.delta(id, watch.agent, growth.model, growth.delta) : false
    }
    const row = parseClaudeTranscriptRow(line)
    if (!row || (row.at !== null && row.at < this.notBefore)) {
      return false
    }
    const { callId, usage } = row.call
    const counted = watch.calls.get(callId)
    if (counted && counted.path !== path) {
      return false
    }
    watch.calls.set(callId, { path, usage: highestUsage(usage, counted?.usage) })
    return this.sink.call(id, watch.agent, row.call, counted?.usage)
  }
}
