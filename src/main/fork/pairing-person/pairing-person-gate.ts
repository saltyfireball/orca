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
import { forkPluginCaller } from '../plugin-caller/plugin-caller'
import type { DeviceFileNotice, DeviceFileNoticeKind } from '../device-approval/device-rows-record'
import type { RuntimeMobileNotificationController } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import {
  forkPersonAskNoticeBody,
  forkPersonAskReason,
  type PairingPersonTarget
} from '../../../shared/fork/pairing-person-ask-text'
import { forkAskerLabel } from './person-ask-names'
import {
  forkPersonLabel,
  forkPersonWayRound,
  forkUnclaimedPairedClient
} from './unclaimed-paired-client'

export type PairingPersonAsk = {
  action: PairingPersonAction
  /** Who asked, in words: the agent marker or the terminal that hosts an agent. */
  askedBy: string
  /** What is being granted or let in (the device name, the flags). */
  detail: string
  /** BAD-1746: the asking chat or terminal by name, when this host knows it. */
  asker?: string | null
  /** BAD-1746: what the request touches, by name. */
  target?: PairingPersonTarget | null
  /** BAD-1746: the agent's reason, cleaned and capped; never read for the decision. */
  reason?: string | null
}

export type PairingPersonConfirm = (ask: PairingPersonAsk, signal: AbortSignal) => Promise<boolean>

let confirmSlot: PairingPersonConfirm | null = null
let waitMs = PAIRING_PERSON_CONFIRM_WAIT_MS
let settingsSlot: (() => IdleRecoverySettingsSource) | null = null
let windowFocused: (() => boolean) | null = null

/** The desktop app's dialog; none under `orca serve` or orcad, where an agent's request is refused. */
export function setForkPairingPersonConfirm(
  confirm: PairingPersonConfirm | null,
  // BAD-1746: with no focused window the question also goes out as a notice (phones, webhook).
  options: { waitMs?: number; windowFocused?: () => boolean } = {}
): void {
  confirmSlot = confirm
  waitMs = options.waitMs ?? PAIRING_PERSON_CONFIRM_WAIT_MS
  windowFocused = options.windowFocused ?? null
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

/** BAD-2191: the call that asked ended before the answer. */
export class PairingCallerGoneError extends PairingNeedsPersonError {}

export type GateContext = Pick<
  RpcContext,
  | 'caller'
  | 'orchestrationCaller'
  | 'clientKind'
  | 'clientCapabilities'
  | 'runtime'
  | 'forkSocketCallerPid'
  | 'forkSocketPeerPid'
  | 'forkCallerGone'
  | 'plugin'
>

export type PairingCallerEvidence = {
  agentMarker?: string
  terminalHandle?: string
  /** BAD-1449: who asked, when the transport alone makes the caller an agent (the orca CLI). */
  transportAgent?: string
  /** BAD-1746: the caller's Orca session, to name its chat in the question. */
  agentSessionId?: string
  /** BAD-1746: the reason the agent gave (`--reason`); shown, never weighed. */
  reason?: string
}

async function terminalHostsAgent(ctx: GateContext, handle: string): Promise<boolean> {
  try {
    return (await ctx.runtime.parts.agents.getTerminalAgentStatus(handle)).isRunningAgent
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
  // BAD-1923: a plugin's call is the plugin's, unless a person's press in its frame made it.
  if (isPersonCaller(ctx) || ctx.plugin) {
    return forkPluginCaller(ctx) ?? null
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
  return (
    (await forkSocketCallerAgent(ctx)) ??
    evidence.transportAgent ??
    forkUnclaimedPairedClient(ctx) ??
    null
  )
}

/** BAD-1731: the orca CLI over this host's socket, read from the processes that started it. */
export async function forkSocketCallerAgent(ctx: GateContext): Promise<string | null> {
  const pid = ctx.forkSocketCallerPid
  if (ctx.caller?.kind !== 'local-cli' || pid === undefined || !forkCallerProcessTreeReadable()) {
    return null
  }
  // Every orca CLI sends its process id: a call without one was spoken to the socket by hand.
  if (pid === null) {
    return "a caller on this host that spoke the runtime socket without the orca CLI's process id"
  }
  // BAD-1761: the sent pid is the caller's own word; walk from the process the kernel says
  // connected, and read a pid that is not that process as an agent naming someone else's.
  const peer = ctx.forkSocketPeerPid ? await ctx.forkSocketPeerPid() : null
  if (peer === null) {
    return `a caller on this host whose socket peer could not be read (it named process ${pid})`
  }
  if (peer !== pid) {
    return `a caller on this host that named process ${pid} while process ${peer} connected`
  }
  return forkCallerProcessAgent(peer)
}

type PersonAnswer = 'allowed' | 'not-allowed' | 'caller-gone'

/** BAD-2191: `gone` ends the question with the call that asked it: no one is left to act for. */
async function askPerson(
  confirm: PairingPersonConfirm,
  ask: PairingPersonAsk,
  gone: AbortSignal | undefined
): Promise<PersonAnswer> {
  if (gone?.aborted) {
    return 'caller-gone'
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), waitMs)
  })
  let leave = (): void => {}
  const left = new Promise<false>((resolve) => {
    leave = () => resolve(false)
    gone?.addEventListener('abort', leave, { once: true })
  })
  try {
    const allowed = await Promise.race([
      confirm(ask, controller.signal).catch(() => false),
      timedOut,
      left
    ])
    // Read after the answer: an Allow pressed as the caller went grants nothing.
    if (gone?.aborted) {
      return 'caller-gone'
    }
    return allowed ? 'allowed' : 'not-allowed'
  } finally {
    clearTimeout(timer)
    gone?.removeEventListener('abort', leave)
    // Closes the dialog when the wait ran out or the caller went, so a late yes grants nothing.
    controller.abort()
  }
}

export type PairingPersonVerdict = { askedBy: string; confirmedByPerson: boolean }

/** BAD-1746: the question also reaches the paired phones and the inbox's notice targets when no
 *  Orca window is focused, in the dialog's words. The answer is still the window's. */
function noticeOfAsk(ctx: GateContext, ask: PairingPersonAsk): void {
  if (windowFocused?.() !== false) {
    return
  }
  const title = 'An agent waits for your yes in Orca'
  const body = forkPersonAskNoticeBody(ask).slice(0, 600)
  const targets = readIdleRecoverySettings(settingsSlot?.())
  void sendForkNotifyTargets({
    logTag: 'pairing-person',
    desktop: { title, body },
    webhookUrl: targets.notifyWebhookUrl,
    command: targets.notifyCommand,
    payload: () =>
      JSON.stringify({
        event: 'person-question',
        action: ask.action,
        asker: ask.asker ?? ask.askedBy,
        askedBy: ask.askedBy,
        target: ask.target ?? null,
        reason: ask.reason ?? null,
        detail: ask.detail,
        at: new Date().toISOString()
      })
  })
  forkOwnerNoticeToPairedDevices(
    ctx.runtime,
    { id: `fork-person-question:${ask.action}:${Date.now()}`, title, body },
    'a question'
  )
}

/** Returns at once for a person; for an agent, after a person's yes. Throws the refusal. `target`
 *  names what the request touches in the question (BAD-1746). */
export async function forkRequirePairingPerson(
  ctx: GateContext,
  action: PairingPersonAction,
  evidence: PairingCallerEvidence,
  detail: string,
  target?: PairingPersonTarget | null
): Promise<PairingPersonVerdict> {
  const agent = await forkPairingAgentCaller(ctx, evidence)
  if (!agent) {
    return { askedBy: forkPersonLabel(ctx, evidence.terminalHandle), confirmedByPerson: false }
  }
  const what = PAIRING_PERSON_ACTION_TEXT[action]
  const confirm = confirmSlot
  if (!confirm) {
    throw new PairingNeedsPersonError(
      `Refused: ${what} needs a person, and ${agent} asked. This host has no Orca window to ask in. ${forkPersonWayRound(ctx)}.`
    )
  }
  const asker = await forkAskerLabel(ctx, evidence)
  const reason = forkPersonAskReason(evidence.reason)
  const ask: PairingPersonAsk = {
    action,
    askedBy: agent,
    detail,
    ...(asker ? { asker } : {}),
    ...(target ? { target } : {}),
    ...(reason ? { reason } : {})
  }
  noticeOfAsk(ctx, ask)
  const answer = await askPerson(confirm, ask, ctx.forkCallerGone)
  if (answer === 'caller-gone') {
    throw new PairingCallerGoneError(
      `Refused: ${what} needs a person, and ${agent} asked but was gone before the answer. Nothing was changed.`
    )
  }
  if (answer === 'not-allowed') {
    throw new PairingNeedsPersonError(
      `Refused: ${what} needs a person, and ${agent} asked. The user did not allow it in Orca within ${Math.round(waitMs / 1000)} seconds. ${forkPersonWayRound(ctx)}, or to allow it when Orca asks.`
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
 *  BAD-1676: or the record was missing or failed its key (every row held). Returns the notice. */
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
    removed: `Removed from ${fileName} outside the app: ${listed}. The removal stands; pair it again to bring it back.`
  }[kind]
  const title = {
    appeared: 'A device waits for approval',
    unvouched: 'Paired devices wait for approval',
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
  parts: {
    events?: {
      mobileNotifications?: Pick<RuntimeMobileNotificationController, 'dispatchOwnerNotice'>
    }
    host: {
      requireStore(): { getSettings(): unknown }
    }
  }
}

/** BAD-1676: a device file notice goes to the inbox's targets and this host's desktop, and also to
 *  the paired phones and desktop clients, so a held row on a host with no window is seen. */
export function forkDeviceFileNotice(runtime: NoticeRuntime): DeviceFileNotice {
  return (kind, names, file = 'devices') => {
    const { title, body } = notifyForkDeviceFileEdit(kind, names, file)
    forkOwnerNoticeToPairedDevices(
      runtime,
      { id: `fork-device-file:${file}:${kind}:${names.join(',')}`.slice(0, 300), title, body },
      'a device file edit'
    )
  }
}

/** One owner notice to the paired phones and desktop clients; this host's own window already
 *  showed it through the desktop target. */
export function forkOwnerNoticeToPairedDevices(
  runtime: NoticeRuntime,
  notice: { id: string; title: string; body: string },
  what: string
): void {
  try {
    const settings = runtime.parts.host.requireStore().getSettings() as {
      notifications?: Parameters<RuntimeMobileNotificationController['dispatchOwnerNotice']>[1]
    }
    runtime.parts.events?.mobileNotifications?.dispatchOwnerNotice(
      { ...notice, desktop: false },
      settings.notifications
    )
  } catch (error) {
    console.error(`[pairing-person] Could not tell the paired devices of ${what}:`, error)
  }
}
