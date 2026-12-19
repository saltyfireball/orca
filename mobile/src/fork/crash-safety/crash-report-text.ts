// Fork (BAD-1993): the text the error screen's Copy report puts on the clipboard. It is built from
// the phone's own crash records (native-render-log), so it works when nothing else on the app does.
import type { ConnectionLogEntry } from '../../diagnostics/connection/connection-log-types'

/** The newest crash records the report carries. */
export const CRASH_REPORT_MAX_RECORDS = 5

export type CrashReportFacts = {
  appVersion: string | null
  buildNumber: string | null
  platform: string
  /** How many computers are paired; names stay out of the report. */
  pairedComputers: number | null
  safeMode: boolean
  now: number
}

export function crashReportText(
  facts: CrashReportFacts,
  appLog: readonly ConnectionLogEntry[]
): string {
  const crashes = appLog
    .filter((entry) => entry.code === 'native-render-failed')
    .sort((a, b) => b.ts - a.ts)
    .slice(0, CRASH_REPORT_MAX_RECORDS)
  const header = [
    'Blackfish crash report',
    `App: ${facts.appVersion ?? 'unknown'} (${facts.buildNumber ?? 'unknown'})`,
    `Platform: ${facts.platform}`,
    `Paired computers: ${facts.pairedComputers ?? 'unknown'}`,
    `Safe mode: ${facts.safeMode ? 'yes' : 'no'}`,
    `Copied: ${new Date(facts.now).toISOString()}`
  ]
  const body =
    crashes.length === 0
      ? ['No crash is recorded on this phone.']
      : crashes.map((entry, index) =>
          [
            `--- Crash ${index + 1} at ${new Date(entry.ts).toISOString()}`,
            entry.detail ?? ''
          ].join('\n')
        )
  return [...header, '', ...body].join('\n')
}
