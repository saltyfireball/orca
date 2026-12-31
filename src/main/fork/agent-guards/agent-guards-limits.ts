// Agent guards (FORK.md, BAD-679 "Spend caps for every agent"): which spend caps cover an agent
// and what is spent against each, and the cap records a Run's or an automation's resume and
// `orca guards cap --run` change. Split from the engine; it acts on the engine's records.
import {
  agentGuardCapFor,
  agentSpendCounted,
  type AgentGuardCapScope,
  type AgentGuardLimit
} from '../../../shared/fork/agent-guards'
import { roundUsd } from './agent-guards-entries'
import type {
  AgentGuardAgentMeta,
  AgentGuardEngineDeps,
  AgentGuardRun,
  AgentGuardSpend
} from './agent-guards-types'
import { pruneAgentGuardRecords, type AgentGuardRecord } from './agent-guards-state'

/** Spend since the last resume or cap change set a baseline. */
export const spentSince = (record: AgentGuardRecord | undefined, spend: AgentGuardSpend): number =>
  Math.max(0, (spend.totalUsd ?? 0) - (record?.baselineUsd ?? 0))

export class AgentGuardLimits {
  constructor(
    private readonly deps: AgentGuardEngineDeps,
    /** The record of an agent, made when it has none. */
    private readonly recordOf: (id: string, meta?: AgentGuardAgentMeta) => AgentGuardRecord,
    private readonly metaOf: (id: string) => AgentGuardAgentMeta
  ) {}

  /**
   * Every cap that covers an agent with its spend: its own or the default cap, its Run's and its
   * automation's. Empty when none does. Each counts from its last resume. An agent whose own spend
   * is not known has its own caps marked so; one that is only yet to spend has none.
   */
  of(id: string): { limits: AgentGuardLimit[]; run: AgentGuardRun | null } {
    const limits: AgentGuardLimit[] = []
    const record = this.deps.records.get(id)
    const settings = this.deps.settings()
    const spend = this.deps.spend(id)
    const own = agentGuardCapFor(record?.capUsd, spend.isWorker, settings)
    const uncounted = this.uncounted(id)
    const mark = uncounted ? { uncounted } : spend.partial ? { partial: true } : {}
    const pending = spend.totalUsd === null && !uncounted
    if (own !== null && !pending) {
      const spentUsd = roundUsd(spentSince(record, spend))
      limits.push({ scope: 'chat', capUsd: own, spentUsd, ...mark })
    }
    const run = this.deps.run?.(id) ?? null
    const runCap = run ? this.runCapOf(run.rootId) : null
    if (run && runCap !== null) {
      limits.push({
        scope: 'run',
        capUsd: runCap,
        spentUsd: this.runSpentOf(run.rootId, run.totalUsd),
        ...(run.partial ? { partial: true } : {})
      })
    }
    if (record?.automationId) {
      for (const limit of this.deps.automationLimits?.(id, record.automationId) ?? []) {
        const isOwn = limit.scope === 'automation-run'
        if (isOwn && pending) {
          continue
        }
        const baseline = record.limitBaselines?.[limit.scope] ?? 0
        limits.push({
          scope: limit.scope,
          capUsd: limit.capUsd,
          spentUsd: roundUsd(Math.max(0, limit.spentUsd - baseline)),
          ...(isOwn ? mark : limit.partial ? { partial: true } : {})
        })
      }
    }
    return { limits, run }
  }

  /** BAD-2129: whether an agent's own spend is not known, so its own caps cannot stop it. */
  uncounted(
    id: string,
    meta: Pick<AgentGuardAgentMeta, 'agent' | 'kind'> = this.metaOf(id)
  ): boolean {
    const spend = this.deps.spend(id)
    return spend.uncounted ?? (spend.totalUsd === null && !agentSpendCounted(meta.agent, meta.kind))
  }

  /** Whether any cap covers an agent, one with no spend yet included (BAD-2109). */
  covers(id: string): boolean {
    const record = this.deps.records.get(id)
    const own = agentGuardCapFor(record?.capUsd, this.deps.spend(id).isWorker, this.deps.settings())
    return own !== null || this.of(id).limits.length > 0
  }

  /** Whether a cap that covers an agent is reached (BAD-2109). */
  reached(id: string): boolean {
    return this.of(id).limits.some((limit) => limit.spentUsd >= limit.capUsd)
  }

  /** A Run's cap on its coordinator, or the setting's default, or null for none. */
  runCapOf(rootId: string): number | null {
    const own = this.deps.records.get(rootId)?.runCapUsd
    const fallback = this.deps.settings().runCapUsd
    return own ?? (fallback > 0 ? fallback : null)
  }

  /** BAD-2321: a Run's cap with its spend once reached, or null. */
  reachedRunCap(
    run: Pick<AgentGuardRun, 'rootId' | 'totalUsd'>
  ): Omit<AgentGuardLimit, 'scope'> | null {
    const capUsd = this.runCapOf(run.rootId)
    const spentUsd = this.runSpentOf(run.rootId, run.totalUsd)
    return capUsd !== null && spentUsd >= capUsd ? { capUsd, spentUsd } : null
  }

  /** What a Run spent since its cap counted from. */
  runSpentOf(rootId: string, totalUsd: number): number {
    const baseline = this.deps.records.get(rootId)?.limitBaselines?.run ?? 0
    return roundUsd(Math.max(0, totalUsd - baseline))
  }

  /** A resume counts a Run's or an automation's cap from what it has spent by now. */
  setBaseline(
    id: string,
    record: AgentGuardRecord,
    scope: AgentGuardCapScope | undefined,
    meta: (id: string) => AgentGuardAgentMeta
  ): void {
    if (scope === 'run') {
      const run = this.deps.run?.(id)
      if (run) {
        const root = this.recordOf(run.rootId, meta(run.rootId))
        root.limitBaselines = { ...root.limitBaselines, run: roundUsd(run.totalUsd) }
      }
    } else if (scope?.startsWith('automation') && record.automationId) {
      const spent = this.deps
        .automationLimits?.(id, record.automationId)
        .find((limit) => limit.scope === scope)?.spentUsd
      if (spent !== undefined) {
        record.limitBaselines = { ...record.limitBaselines, [scope]: roundUsd(spent) }
      }
    }
  }

  /**
   * A Run's own cap, kept on its coordinator (`orca guards cap --run`); 0 drops it so the default
   * applies again. The Run's spend counts from now.
   */
  async setRunCap(
    id: string,
    usd: number
  ): Promise<{ capUsd: number | null; spentUsd: number; rootId: string }> {
    // An agent with no worker yet has spent too: its Run counts that from its first worker on.
    const run = this.deps.run?.(id) ?? {
      rootId: id,
      memberIds: [id],
      totalUsd: this.deps.spend(id).totalUsd ?? 0
    }
    const root = this.recordOf(run.rootId)
    if (usd > 0) {
      root.runCapUsd = roundUsd(usd)
      root.limitBaselines = { ...root.limitBaselines, run: roundUsd(run.totalUsd) }
    } else {
      delete root.runCapUsd
      if (root.limitBaselines) {
        delete root.limitBaselines.run
      }
    }
    root.at = this.deps.now()
    pruneAgentGuardRecords(this.deps.records, this.deps.now())
    await this.deps.save()
    this.deps.changed()
    return { capUsd: root.runCapUsd ?? null, spentUsd: 0, rootId: run.rootId }
  }

  /** An automation started this agent: its automation caps cover it from now. */
  async noteAutomation(
    id: string,
    automationId: string,
    meta: AgentGuardAgentMeta,
    reused = false
  ): Promise<void> {
    const record = this.recordOf(id, meta)
    if (record.automationId === automationId && !reused) {
      return
    }
    record.automationId = automationId
    if (reused) {
      // BAD-2219: what the chat spent before this run is not this run's.
      record.limitBaselines = {
        ...record.limitBaselines,
        'automation-run': roundUsd(this.deps.spend(id).totalUsd ?? 0)
      }
    }
    record.at = this.deps.now()
    await this.deps.save()
    this.deps.changed()
  }

  /** A chat's own cap; 0 drops it so the default applies again. Its spend counts from now. */
  async setChatCap(
    id: string,
    usd: number,
    meta: AgentGuardAgentMeta
  ): Promise<{ capUsd: number | null; spentUsd: number }> {
    const record = this.recordOf(id, meta)
    if (usd > 0) {
      record.capUsd = roundUsd(usd)
      record.baselineUsd = roundUsd(this.deps.spend(id).totalUsd ?? 0)
    } else {
      delete record.capUsd
    }
    record.at = this.deps.now()
    pruneAgentGuardRecords(this.deps.records, this.deps.now())
    await this.deps.save()
    this.deps.changed()
    return {
      capUsd: record.capUsd ?? null,
      spentUsd: roundUsd(spentSince(record, this.deps.spend(id)))
    }
  }
}
