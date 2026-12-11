// BAD-1374 (FORK.md "Pairing and device approval need a person"): a pairing link and a device
// approval asked by an agent wait for a person's yes in the app; a person's own call goes at once.
// The agent is read from the CLI's environment marker and the caller's terminal, both reported by
// the caller, and since BAD-1731 from the processes that started the orca CLI on this host, which an
// agent that clears its environment cannot strip (the command guard is the other net).
// Keep electron out of this file: orcad loads it; the desktop app sets the confirm.
import type { RpcContext } from '../../runtime/rpc/core'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import {
  readIdleRecoverySettings,
  type IdleRecoverySettingsSource
} from '../../../shared/fork/idle-recovery-settings'
import {
  FORK_PAIRING_NEEDS_PERSON_CODE,
  PAIRING_PERSON_ACTION_TEXT,
  PAIRING_PERSON_CONFIRM_WAIT_MS,
  type PairingPersonAction
} from '../../../shared/fork/pairing-person'
import { sendForkNotifyTargets } from '../idle-recovery/idle-recovery-notify'
import { forkCallerProcessAgent, forkCallerProcessTreeReadable } from './caller-process-tree'
import type { DeviceFileNotice, DeviceFileNoticeKind } from '../device-approval/device-rows-record'
import type { RuntimeMobileNotificationController } from '../../runtime/push/notifications/runtime-mobile-notification-controller'

export type PairingPersonAsk = {
  action: PairingPersonAction
  /** Who asked, in words: the agent marker or the terminal that hosts an agent. */
  askedBy: string
  /** What is being granted or let in (the device name, the flags). */
  detail: string
}

export type PairingPersonConfirm = (ask: PairingPersonAsk, signal: AbortSignal) => Promise<boolean>

let confirmSlot: PairingPersonConfirm | null = null
let waitMs = PAIRING_PERSON_CONFIRM_WAIT_MS
let settingsSlot: (() => IdleRecoverySettingsSource) | null = null

/** The desktop app's dialog; none under `orca serve` or orcad, where an agent's request is refused. */
export function setForkPairingPersonConfirm(
  confirm: PairingPersonConfirm | null,
  options: { waitMs?: number } = {}
): void {
  confirmSlot = confirm
  waitMs = options.waitMs ?? PAIRING_PERSON_CONFIRM_WAIT_MS
}

/** The settings the owner notice reads its webhook and command targets from. */
export function setForkPairingPersonSettings(
  read: (() => IdleRecoverySettingsSource) | null
): void {
  settingsSlot = read
}

export class PairingNeedsPersonError extends Error {
  readonly code = FORK_PAIRING_NEEDS_PERSON_CODE
}

export type GateContext = Pick<
  RpcContext,
  | 'caller'
  | 'orchestrationCaller'
  | 'clientKind'
  | 'clientCapabilities'
  | 'runtime'
  | 'forkSocketCallerPid'
>

export type PairingCallerEvidence = {
  agentMarker?: string
  terminalHandle?: string
  /** BAD-1449: who asked, when the transport alone makes the caller an agent (the orca CLI). */
  transportAgent?: string
}

async function terminalHostsAgent(ctx: GateContext, handle: string): Promise<boolean> {
  try {
    return (await ctx.runtime.getTerminalAgentStatus(handle)).isRunningAgent
  } catch {
    // A handle this host does not know is no terminal of its agents.
    return false
  }
}

/** The agent behind this call, in words; null for a person (the app, a phone, a plain shell). */
export async function forkPairingAgentCaller(
  ctx: GateContext,
  evidence: PairingCallerEvidence
): Promise<string | null> {
  if (isPersonCaller(ctx)) {
    return null
  }
  if (evidence.agentMarker) {
    const where = ctx.caller?.kind === 'paired-device' ? ' on a paired computer' : ''
    return `an agent${where} (its shell has ${evidence.agentMarker} set)`
  }
  // A paired computer's terminal handle names a terminal there, not here.
  if (
    ctx.caller?.kind !== 'paired-device' &&
    evidence.terminalHandle &&
    (await terminalHostsAgent(ctx, evidence.terminalHandle))
  ) {
    return `the agent in terminal ${evidence.terminalHandle}`
  }
  return (await socketCallerAgent(ctx)) ?? evidence.transportAgent ?? null
}

/** BAD-1731: the orca CLI over this host's socket, read from the processes that started it. */
async function socketCallerAgent(ctx: GateContext): Promise<string | null> {
  const pid = ctx.forkSocketCallerPid
  if (ctx.caller?.kind !== 'local-cli' || pid === undefined || !forkCallerProcessTreeReadable()) {
    return null
  }
  // Every orca CLI sends its process id: a call without one was spoken to the socket by hand.
  return pid === null
    ? "a caller on this host that spoke the runtime socket without the orca CLI's process id"
    : forkCallerProcessAgent(pid)
}

function personLabel(ctx: GateContext, evidence: PairingCallerEvidence): string {
  if (ctx.caller?.kind === 'desktop') {
    return 'the Orca window'
  }
  if (ctx.caller?.kind === 'paired-device') {
    if (ctx.clientKind === 'mobile') {
      return 'a paired phone'
    }
    return ctx.caller.agent === true ? "a person at a paired computer's CLI" : 'a paired window'
  }
  return evidence.terminalHandle
    ? `a person in terminal ${evidence.terminalHandle}`
    : 'a shell outside Orca'
}

async function askPerson(confirm: PairingPersonConfirm, ask: PairingPersonAsk): Promise<boolean> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), waitMs)
  })
  try {
    return await Promise.race([confirm(ask, controller.signal).catch(() => false), timedOut])
  } finally {
    clearTimeout(timer)
    // Closes the dialog when the wait ran out, so a late yes grants nothing.
    controller.abort()
  }
}

export type PairingPersonVerdict = { askedBy: string; confirmedByPerson: boolean }

/** Returns at once for a person; for an agent, after a person's yes. Throws the refusal. */
export async function forkRequirePairingPerson(
  ctx: GateContext,
  action: PairingPersonAction,
  evidence: PairingCallerEvidence,
  detail: string
): Promise<PairingPersonVerdict> {
  const agent = await forkPairingAgentCaller(ctx, evidence)
  if (!agent) {
    return { askedBy: personLabel(ctx, evidence), confirmedByPerson: false }
  }
  const what = PAIRING_PERSON_ACTION_TEXT[action]
  const confirm = confirmSlot
  if (!confirm) {
    throw new PairingNeedsPersonError(
      `Refused: ${what} needs a person, and ${agent} asked. This host has no Orca window to ask in. Ask the user to run the command in their own terminal.`
    )
  }
  if (!(await askPerson(confirm, { action, askedBy: agent, detail }))) {
    throw new PairingNeedsPersonError(
      `Refused: ${what} needs a person, and ${agent} asked. The user did not allow it in Orca within ${Math.round(waitMs / 1000)} seconds. Ask the user to run the command in their own terminal, or to allow it when Orca asks.`
    )
  }
  return { askedBy: agent, confirmedByPerson: true }
}

/** One owner notice per link or approval: the desktop always, the inbox's webhook and command when set. */
export function notifyForkPairingGranted(
  action: PairingPersonAction,
  verdict: PairingPersonVerdict,
  detail: string
): void {
  const targets = readIdleRecoverySettings(settingsSlot?.())
  const asked = verdict.confirmedByPerson
    ? `${verdict.askedBy} asked; you allowed it`
    : `${verdict.askedBy} asked`
  void sendForkNotifyTargets({
    logTag: 'pairing-person',
    desktop: {
      title: action === 'approve-device' ? 'A device was approved' : 'A pairing link was made',
      body: `${asked}. ${detail}`.slice(0, 300)
    },
    webhookUrl: targets.notifyWebhookUrl,
    command: targets.notifyCommand,
    payload: () =>
      JSON.stringify({
        event: action === 'approve-device' ? 'device-approved' : 'pairing-link-created',
        action,
        askedBy: verdict.askedBy,
        confirmedByPerson: verdict.confirmedByPerson,
        detail,
        at: new Date().toISOString()
      })
  })
}

/** BAD-1579: orca-devices.json changed outside the app: a row appeared (held) or one was removed.
 *  BAD-1676: or the record was missing or failed its key (every row held), or the first start with
 *  the keyed record kept the rows the old record vouched for. Returns the notice it sent. */
export function notifyForkDeviceFileEdit(
  kind: DeviceFileNoticeKind,
  names: readonly string[],
  // BAD-1619: bot-share-devices.json, the devices of teammates a bot is shared with.
  file: 'devices' | 'bot-share' = 'devices'
): { title: string; body: string } {
  const listed = names.join(', ').slice(0, 200)
  const fileName = file === 'bot-share' ? 'the shared bot device file' : 'the device file'
  const wait = 'It waits for your approval in Settings > Blackfish > Device approval.'
  const body = {
    appeared: `Added to ${fileName} from outside the app: ${listed}. ${wait}`,
    unvouched: `The app's record of the rows it wrote in ${fileName} was missing or did not check against its key, so every row there waits for your approval in Settings > Blackfish > Device approval: ${listed}.`,
    adopted: `The record of the rows the app wrote in ${fileName} is now signed with a key; the rows the old record named were kept as paired: ${listed}. Remove any you do not know in Settings > Blackfish > Device approval.`,
    removed: `Removed from ${fileName} outside the app: ${listed}. The removal stands; pair it again to bring it back.`
  }[kind]
  const title = {
    appeared: 'A device waits for approval',
    unvouched: 'Paired devices wait for approval',
    adopted: 'Paired devices kept with a signed record',
    removed: 'A paired device was removed'
  }[kind]
  const targets = readIdleRecoverySettings(settingsSlot?.())
  void sendForkNotifyTargets({
    logTag: 'pairing-person',
    desktop: { title, body },
    webhookUrl: targets.notifyWebhookUrl,
    command: targets.notifyCommand,
    payload: () =>
      JSON.stringify({
        event: {
          removed: 'device-file-row-removed',
          adopted:
            file === 'bot-share' ? 'bot-share-file-rows-adopted' : 'device-file-rows-adopted',
          appeared: file === 'bot-share' ? 'bot-share-file-row-held' : 'device-file-row-held',
          unvouched: file === 'bot-share' ? 'bot-share-file-row-held' : 'device-file-row-held'
        }[kind],
        devices: names,
        at: new Date().toISOString()
      })
  })
  return { title, body }
}

export type NoticeRuntime = {
  requireStore(): { getSettings(): unknown }
  dispatchOwnerNotice?: RuntimeMobileNotificationController['dispatchOwnerNotice']
}

/** BAD-1676: a device file notice goes to the inbox's targets and this host's desktop, and also to
 *  the paired phones and desktop clients, so a held row on a host with no window is seen. */
export function forkDeviceFileNotice(runtime: NoticeRuntime): DeviceFileNotice {
  return (kind, names, file = 'devices') => {
    const { title, body } = notifyForkDeviceFileEdit(kind, names, file)
    try {
      const settings = runtime.requireStore().getSettings() as {
        notifications?: Parameters<RuntimeMobileNotificationController['dispatchOwnerNotice']>[1]
      }
      runtime.dispatchOwnerNotice?.(
        {
          id: `fork-device-file:${file}:${kind}:${names.join(',')}`.slice(0, 300),
          title,
          body,
          // This host's own window already showed it through the desktop target above.
          desktop: false
        },
        settings.notifications
      )
    } catch (error) {
      console.error('[device-rows] Could not tell the paired devices of a device file edit:', error)
    }
  }
}
