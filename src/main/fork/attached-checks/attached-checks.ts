// BAD-2160 (FORK.md "A safety check that lost its host"): fork checks that find their data through an
// object upstream owns do nothing when an upstream merge moves it, with no conflict and no error. Once
// the runtime is ready each is asked whether it is attached; one that is not is logged by name and
// told to the owner. Device approval also refuses by itself (`forkDeviceApprovalWait`).
// Keep electron out of this file: orcad loads it.
import { sendForkNotifyTargets } from '../idle-recovery/idle-recovery-notify'
import { readIdleRecoverySettings } from '#shared/fork/idle-recovery-settings'
import { forkDeviceApprovalAttachment } from '../device-approval/device-approval-service'
import {
  forkOwnerNoticeToPairedDevices,
  type NoticeRuntime
} from '../pairing-person/pairing-person-gate'

export type DetachedCheck = { name: string; effect: string }

/** The checks that are not attached to this runtime; `wholeRuntime` is whether it was recognised. */
export function forkDetachedChecks(runtime: WeakKey, wholeRuntime: boolean): DetachedCheck[] {
  const approval = forkDeviceApprovalAttachment(runtime)
  return [
    ...(approval.host
      ? []
      : [{ name: 'device approval', effect: 'every paired device is refused' }]),
    ...(approval.rows
      ? []
      : [
          {
            name: 'device file check',
            effect: 'a device added to the device file from outside the app is not held'
          }
        ]),
    ...(wholeRuntime
      ? []
      : [
          {
            name: 'usage-limit carry-on',
            effect: 'a worker stopped on a usage limit does not move to another account'
          },
          {
            name: "bots' own-removal check",
            effect: "a bot may be refused the removal of its own finished worker's workspace"
          }
        ])
  ]
}

/** Says which checks are not attached, once at start; a normal start says nothing. */
export function forkReportDetachedChecks(
  runtime: WeakKey & NoticeRuntime,
  wholeRuntime: boolean
): void {
  const detached = forkDetachedChecks(runtime, wholeRuntime)
  if (detached.length === 0) {
    return
  }
  for (const { name, effect } of detached) {
    console.error(`[fork attached checks] ${name} is not attached: ${effect}`)
  }
  const title = 'A Blackfish check is not running'
  const listed = detached.map(({ name, effect }) => `${name} (${effect})`).join('; ')
  const body = `This build started without: ${listed}. Install another version, or report it.`
  let settings: Parameters<typeof readIdleRecoverySettings>[0]
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the app's settings; the reader checks each field.
    settings = runtime.parts.host.requireStore().getSettings() as typeof settings
  } catch {
    // No settings store: the desktop notice still goes.
  }
  const targets = readIdleRecoverySettings(settings)
  void sendForkNotifyTargets({
    logTag: 'attached-checks',
    desktop: { title, body },
    webhookUrl: targets.notifyWebhookUrl,
    command: targets.notifyCommand,
    payload: () =>
      JSON.stringify({
        event: 'checks-not-attached',
        checks: detached.map(({ name }) => name),
        at: new Date().toISOString()
      })
  })
  forkOwnerNoticeToPairedDevices(
    runtime,
    { id: `fork-detached-checks:${detached.map(({ name }) => name).join(',')}`, title, body },
    'a check that is not attached'
  )
}
