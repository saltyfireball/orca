// One notice to the owner: this desktop, the Decision inbox's webhook and command, and the paired phones
// and computers. BAD-2374 and BAD-2358 tell the owner through it. Keep electron out: orcad loads it.
import { readIdleRecoverySettings } from '#shared/fork/idle-recovery-settings'
import {
  forkOwnerNoticeToPairedDevices,
  type NoticeRuntime
} from '../pairing-person/pairing-person-gate'
import { sendForkNotifyTargets } from './idle-recovery-notify'

export function sendForkOwnerNotice(
  runtime: NoticeRuntime,
  notice: {
    logTag: string
    /** The same id again replaces the notice on a phone. */
    id: string
    title: string
    body: string
    /** The JSON for the webhook and the command. */
    payload: Record<string, unknown>
  }
): void {
  const { title, body, logTag } = notice
  const targets = readIdleRecoverySettings(settingsOf(runtime))
  void sendForkNotifyTargets({
    logTag,
    desktop: { title, body },
    webhookUrl: targets.notifyWebhookUrl,
    command: targets.notifyCommand,
    payload: () => JSON.stringify({ ...notice.payload, at: new Date().toISOString() })
  })
  forkOwnerNoticeToPairedDevices(runtime, { id: notice.id.slice(0, 300), title, body }, logTag)
}

function settingsOf(runtime: NoticeRuntime): Parameters<typeof readIdleRecoverySettings>[0] {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the app's settings; the reader checks each field.
    return runtime.parts.host.requireStore().getSettings() as Parameters<
      typeof readIdleRecoverySettings
    >[0]
  } catch {
    // No settings store: the desktop notice still goes.
    return undefined
  }
}
