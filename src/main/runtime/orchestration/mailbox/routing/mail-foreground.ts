import { rankTerminalDeliveryRefusal } from '../../../terminal/wait/terminal-delivery-refusal'
import {
  isSameAgentProcess,
  type AgentProcessIdentity
} from '#shared/agent-status/process/agent-process-presence'
import { resolveTerminalTitlePolicyAgentType } from '#shared/agent-status/title/terminal-title-agent-type'
import { launchedAgentHostOf } from '../../../terminal/wait/launched-agent-foregrounds'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  readLocalPtyRootPid,
  readNamedAgentForeground
} from '../../../terminal/wait/launched-agent-foreground'
import type { LaunchedAgentForeground } from '../../../terminal/wait/launched-agent-foreground-verdict'
import {
  readPaneFrontEvidence,
  type PaneFrontEvidence
} from '../../../terminal/wait/pane-front-evidence'
import { isLaunchStarting } from '../../../terminal/launch/launch-evidence'
import { isShellInFront } from '../../../terminal/wait/shell-in-front'
import { isScreenIdleRefused } from '../../../terminal/wait/statusless-agent-mail-readiness'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import type { RuntimePtyController } from '../../../terminal/lifecycle/runtime-pty-controller-contract'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { TerminalDeliveryRecheck } from '../../../terminal/wait/terminal-delivery-recheck'
import type { ObservedAgentStatusPaneIdentity } from '../../../../agent-hooks/observations/agent-status-ipc-boundary'
import type { PaneAgentIdentity } from '../../../../agent-hooks/server/panes/pane-agent-identity'
import type { PtyPaneKeys } from '../../../terminal/identity/pty-pane-keys'
import type { TuiIdleEvidenceSource } from '../../../terminal/wait/tui-idle-evidence-source'
import type { TerminalScreenIdle } from '../../../terminal/output/terminal-screen-idle'
import type { ForegroundShellProbe } from './mailbox-delivery-target'

type PaneHookOwner = {
  paneKey: string
  agent: TuiAgent
  process: AgentProcessIdentity
  reportedAt: number
}
type UnprovenMailHookOwner = { owner: PaneHookOwner; detached: boolean; outputSequence: number }

type MailForegroundHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getPtyController(): RuntimePtyController | null
  getOutputSequence(ptyId: string): number
  getPaneAgent(ptyId: string): TerminalAgent | null
  readLaunchedAgentForeground(
    ptyId: string,
    agent: TuiAgent | null
  ): Promise<LaunchedAgentForeground>
  getDeliveryRecheck(): TerminalDeliveryRecheck
}

/** What the agent hooks last reported for a pane. */
type MailHookReads = {
  checkPresence(paneKey: string): Promise<'live' | 'unverifiable' | 'exited' | null> | undefined
  observed(paneKey: string): ObservedAgentStatusPaneIdentity
  paneIdentity(paneKey: string): PaneAgentIdentity | null
}

/** Whether mail may be typed into a terminal: the agent it is for must be in front. */
export class MailForeground {
  /** Terminals whose hook-named agent the last mail probe could not prove in front. */
  private readonly unprovenHookOwners = new WeakMap<
    RuntimePtyWorktreeRecord,
    UnprovenMailHookOwner
  >()
  /** Fork (BAD-2348): the output each terminal had when a shell was last seen in front of it. */
  private readonly shellSeenAt = new WeakMap<RuntimePtyWorktreeRecord, number>()

  constructor(
    private readonly host: MailForegroundHost,
    private readonly hooks: MailHookReads,
    private readonly paneKeys: PtyPaneKeys,
    private readonly idleEvidence: TuiIdleEvidenceSource,
    private readonly screenIdle: TerminalScreenIdle
  ) {}

  /** The agent mail's guards apply to: the pane's own, else the one its hooks name. A wrapper such as
   *  sudo runs the agent on a pty of its own, so the pane's foreground never names it (#47058).
   *  Agent Teams runs Claude itself, so it gets Claude's guards. */
  getRecipientAgent(ptyId: string): TerminalAgent | null {
    const agent = this.host.getPaneAgent(ptyId) ?? this.readHookOwner(ptyId)?.agent ?? null
    return agent === 'claude-agent-teams' ? 'claude' : agent
  }

  hasUnprovenHookOwner(pty: RuntimePtyWorktreeRecord): boolean {
    return this.unprovenHookOwners.has(pty)
  }

  /** The last probe found a shell where the agent was, and nothing was painted there since. */
  isShellSeenInFront(pty: RuntimePtyWorktreeRecord): boolean {
    return this.shellSeenAt.get(pty) === this.host.getOutputSequence(pty.ptyId)
  }

  /** Fork (BAD-2348): who was in the terminal, also once the exit retired its launch. */
  getLastAgent(ptyId: string): TerminalAgent | null {
    return this.getRecipientAgent(ptyId) ?? this.host.getPty(ptyId)?.exitedAgent ?? null
  }

  /** Fork (BAD-2348): looks for a shell where an agent was, for mail that no delivery probed. */
  async lookForShell(ptyId: string): Promise<void> {
    const pty = this.host.getPty(ptyId)
    const agent = this.getLastAgent(ptyId)
    // A launch shows its shell until the agent has started.
    const starting = pty && isTuiAgent(agent) && isLaunchStarting(pty, agent)
    if (agent && !starting && this.canSeeShell(ptyId)) {
      await this.readShellInFront(ptyId, agent)
    }
  }

  /** The hooks' agent, only where mail would be held without it. */
  readHeldHookOwner(ptyId: string): PaneHookOwner | null {
    const pty = this.host.getPty(ptyId)
    const owner = pty && !this.host.getPaneAgent(ptyId) ? this.readHookOwner(ptyId) : null
    return pty && owner && rankTerminalDeliveryRefusal(this.idleEvidence, pty, false) ? owner : null
  }

  /** The last probe's refusal still stands: a program that comes to the front paints, an agent that
   *  changes reports, and a detached process never returns. */
  isHookOwnerStillUnproven(ptyId: string): boolean {
    const pty = this.host.getPty(ptyId)
    const unproven = pty && this.unprovenHookOwners.get(pty)
    const owner = unproven ? this.readHookOwner(ptyId) : null
    return (
      !!unproven &&
      !!owner &&
      isSameAgentProcess(owner.process, unproven.owner.process) &&
      (unproven.detached ||
        (owner.reportedAt === unproven.owner.reportedAt &&
          this.host.getOutputSequence(ptyId) === unproven.outputSequence))
    )
  }

  /** Mail waits while a shell is in front: the pane's agent status outlives the agent's exit.
   *  A local daemon without per-terminal foreground observation would list every session per read. */
  shellProbe(ptyId: string): ForegroundShellProbe | null {
    const pty = this.host.getPty(ptyId)
    if (pty?.screenIdleAgent) {
      return this.screenIdleForegroundProbe(pty)
    }
    const hookOwner = this.readHeldHookOwner(ptyId)
    const agent =
      this.host.getPaneAgent(ptyId) ??
      hookOwner?.agent ??
      (pty?.lastOscTitle ? resolveTerminalTitlePolicyAgentType(pty.lastOscTitle) : null)
    if (
      (!isTuiAgent(agent) && (agent !== null || !pty?.lastExplicitAgentStatus)) ||
      !this.canSeeShell(ptyId)
    ) {
      return null
    }
    return {
      incarnationId: this.host.getPty(ptyId)?.incarnationId ?? null,
      read: async () => {
        const outputSequence = this.host.getOutputSequence(ptyId)
        const shell = await this.readShellInFront(ptyId, agent)
        if (!pty || !hookOwner) {
          return shell
        }
        const front = shell
          ? 'unproven'
          : await this.readHookOwnerFront(ptyId, pty.incarnationId ?? undefined, hookOwner)
        if (front === 'in-front') {
          this.unprovenHookOwners.delete(pty)
          return false
        }
        this.unprovenHookOwners.set(pty, {
          owner: hookOwner,
          detached: front === 'detached',
          outputSequence
        })
        return true
      },
      ...(hookOwner
        ? { onHeld: (reserved) => this.host.getDeliveryRecheck().arm(ptyId, reserved) }
        : {})
    }
  }

  /** Read again before a typed notice's Enter; `agent` when the pane's idle is a report, not a screen. */
  async confirmBeforeEnter(ptyId: string): Promise<LaunchedAgentForeground> {
    const pty = this.host.getPty(ptyId)
    if (!pty?.screenIdleAgent) {
      // Fork (BAD-2348): the agent can exit between the notice and its Enter.
      const agent = this.getRecipientAgent(ptyId)
      return this.canSeeShell(ptyId) && (await this.readShellInFront(ptyId, agent))
        ? 'shell'
        : 'agent'
    }
    const foreground = await this.readScreenIdleForeground(pty)
    if (foreground === 'shell') {
      this.screenIdle.withdraw(ptyId)
    }
    return foreground
  }

  async assertBeforeEnter(ptyId: string): Promise<void> {
    if ((await this.confirmBeforeEnter(ptyId)) !== 'agent') {
      throw new Error('terminal_not_writable')
    }
  }

  private canSeeShell(ptyId: string): boolean {
    const host = launchedAgentHostOf(this.host.getPty(ptyId))
    // Windows proves only a local non-WSL shell alone; wsl.exe and SSH reads never see the agent.
    return host.windows
      ? host.shellAloneProvable
      : host.remote || !!this.host.getPtyController()?.supportsForegroundObservation?.(ptyId)
  }

  private async readShellInFront(ptyId: string, agent: TerminalAgent | null): Promise<boolean> {
    const pty = this.host.getPty(ptyId)
    const outputSequence = this.host.getOutputSequence(ptyId)
    const shell = await isShellInFront(this.host, ptyId, agent)
    if (pty && shell) {
      this.shellSeenAt.set(pty, outputSequence)
    } else if (pty) {
      this.shellSeenAt.delete(pty)
    }
    return shell
  }

  private async readHookOwnerFront(
    ptyId: string,
    incarnationId: string | undefined,
    owner: PaneHookOwner
  ): Promise<PaneFrontEvidence> {
    // The presence check first: it settles an exit or a stop on the row.
    if ((await this.hooks.checkPresence(owner.paneKey)) !== 'live') {
      return 'unproven'
    }
    const rootPid = await readLocalPtyRootPid(
      this.host.getPtyController(),
      ptyId,
      incarnationId
    ).catch(() => undefined)
    return rootPid ? readPaneFrontEvidence(rootPid, owner.process.pid) : 'unproven'
  }

  private readHookOwner(ptyId: string): PaneHookOwner | null {
    const incarnationId = this.host.getPty(ptyId)?.incarnationId
    // Why: the hook row outlives its agent, so it counts only where the host can prove who is in front.
    if (
      !incarnationId ||
      launchedAgentHostOf(this.host.getPty(ptyId)).windows ||
      !this.host.getPtyController()?.supportsForegroundObservation?.(ptyId)
    ) {
      return null
    }
    for (const paneKey of this.paneKeys.collect(ptyId)) {
      const observed = this.hooks.observed(paneKey)
      if (
        observed.kind !== 'observed' ||
        observed.processIncarnation !== `${ptyId}:${incarnationId}`
      ) {
        continue
      }
      const identity = this.hooks.paneIdentity(paneKey)
      if (identity?.sessionOwner && isTuiAgent(identity.status.agentType)) {
        const { agentType: agent, receivedAt: reportedAt } = identity.status
        return { paneKey, agent, process: identity.sessionOwner, reportedAt }
      }
    }
    return null
  }

  /** Only the agent's own fresh name lets mail into a pane idle by its ready screen alone: a shell
   *  without command marks shows that screen after the agent exits. */
  private screenIdleForegroundProbe(pty: RuntimePtyWorktreeRecord): ForegroundShellProbe {
    const { ptyId } = pty
    return {
      incarnationId: pty.incarnationId,
      read: async () => {
        const named = (await this.readScreenIdleForeground(pty)) === 'agent'
        pty.screenIdleRefusals = named ? 0 : (pty.screenIdleRefusals ?? 0) + 1
        return !named
      },
      onHeld: (mailboxes) => {
        this.screenIdle.withdraw(ptyId)
        if (!isScreenIdleRefused(pty)) {
          this.host.getDeliveryRecheck().arm(ptyId, mailboxes)
        }
      }
    }
  }

  private async readScreenIdleForeground(
    pty: RuntimePtyWorktreeRecord
  ): Promise<LaunchedAgentForeground> {
    const { ptyId, incarnationId, screenIdleAgent } = pty
    if (!screenIdleAgent) {
      return 'unknown'
    }
    // An SSH owner fences its evidence but serves no fresh-name read.
    const foreground = await (pty.connectionId
      ? this.host.readLaunchedAgentForeground(ptyId, screenIdleAgent)
      : readNamedAgentForeground(this.host.getPtyController(), ptyId, screenIdleAgent))
    if (this.host.getPty(ptyId) !== pty || pty.incarnationId !== incarnationId) {
      return 'unknown'
    }
    pty.screenIdleUnnamed = foreground !== 'agent'
    return foreground
  }
}
