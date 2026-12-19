import { sanitizeCrashReportString } from '../../../src/shared/crash-reporting/crash-report-redaction'
import { captureBridgeError } from '../mobile-web-shell/bridge/protocol/bridge-error-capture'
import { connectionLogStore } from './connection/persisted-connection-log-store'
import { launchCrashStreak } from '../fork/crash-safety/launch-crash-streak'
import { crashFirstLine } from '../fork/crash-safety/crash-first-line'

export const NATIVE_APP_LOG_ID = 'orca:native-app'
let sequence = 0

export function recordNativeRenderError(
  error: unknown,
  route: string,
  // Fork (BAD-1993): a crash a row boundary contained leaves the screen up, so it is no crashing launch.
  options?: { contained?: boolean }
): void {
  const ts = Date.now()
  const category = captureBridgeError(error).category
  let frames = ''
  try {
    if (error instanceof Error && typeof error.stack === 'string') {
      // Only frames: multiline error messages can contain user content.
      const prefix = `${error.name}: ${error.message}`
      frames = (error.stack.startsWith(prefix) ? error.stack.slice(prefix.length) : '')
        .split(/\r?\n/)
        .filter((line) => /^\s+at /.test(line))
        .join('\n')
    }
  } catch {
    // A thrown value can have an unreadable stack getter.
  }
  connectionLogStore.append(NATIVE_APP_LOG_ID, {
    id: `native-render-${ts}-${++sequence}`,
    ts,
    level: 'error',
    code: 'native-render-failed',
    message: 'Native screen failed to render',
    // Fork (BAD-1993): the error's first line too, so a copied report names the cause.
    detail: sanitizeCrashReportString(
      [`/${route || 'index'}: ${category}`, crashFirstLine(error), frames]
        .filter(Boolean)
        .join('\n'),
      3_000
    )
  })
  if (!options?.contained) {
    void launchCrashStreak.noteCrash().catch(() => {})
  }
}
