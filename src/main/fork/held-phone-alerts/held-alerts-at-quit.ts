// BAD-2363 (FORK.md): a quit waits this long for the gateway to take the questions held for a phone.
import { settleWithinMs } from '../../startup/quit/quit-teardown-deadline'

const QUIT_WAIT_MS = 3_000

export async function settleHeldPhoneAlerts(sent: Promise<unknown> | undefined): Promise<void> {
  if (sent) {
    await settleWithinMs(sent, QUIT_WAIT_MS)
  }
}
