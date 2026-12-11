// Fork (BAD-1502, FORK.md "Custom ACP agents", Turn author): where each custom ACP turn's author came
// from, one line per prompt in fork-custom-acp-author.log in the app's data folder (mode 0600, kept
// to two 1 MB files), so a device's turn can be traced from the log alone. Ids and fixed words only:
// no names, text, tokens or keys.
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { AgentJournalTypedBy } from '../../../shared/agent-session/journal/agent-journal-typed-by'
import {
  createBoundedLogFileWriter,
  type BoundedLogFileWriter
} from '../../observability/bounded-log-file-writer'
import { forkOwnerDeviceMark } from '../device-approval/owner-device-marks'

export const CUSTOM_ACP_AUTHOR_LOG_FILE = 'fork-custom-acp-author.log'

export type AcpAuthorOriginReason =
  | 'desktop-window'
  | 'marked'
  | 'inherited'
  | 'unmarked'
  | 'agent-cli'
  | 'no-caller'

/** The device a turn was typed on and why its author reads as it does. */
export type AcpAuthorOrigin = {
  device: string
  reason: AcpAuthorOriginReason
  /** On `inherited`: the marked row the device key moved from. */
  via?: string
}

export function acpAuthorOrigin(typedBy: AgentJournalTypedBy | undefined): AcpAuthorOrigin {
  if (typedBy?.by === 'host') {
    return { device: 'desktop-window', reason: 'desktop-window' }
  }
  if (typedBy?.by === 'agent') {
    return { device: typedBy.deviceId ?? 'none', reason: 'agent-cli' }
  }
  if (typedBy?.by !== 'device') {
    return { device: 'none', reason: 'no-caller' }
  }
  const mark = forkOwnerDeviceMark(typedBy.deviceId)
  if (!mark) {
    return { device: typedBy.deviceId, reason: 'unmarked' }
  }
  return mark.inheritedFrom === undefined
    ? { device: typedBy.deviceId, reason: 'marked' }
    : { device: typedBy.deviceId, reason: 'inherited', via: mark.inheritedFrom }
}

// One token per value: ids and fixed words never hold spaces, anything else is cut to one.
const token = (value: string): string => value.replace(/[^\w.:-]/g, '_').slice(0, 80) || 'none'

/** `<ISO time> custom-acp author session=<id> message=<id|none> kind=<kind> device=<id|desktop-window|none> reason=<reason>[ via=<id>]` */
export function formatAcpAuthorLine(
  entry: { sessionId?: string; clientMessageId?: string; kind: string } & AcpAuthorOrigin,
  at: Date
): string {
  const fields = [
    `session=${token(entry.sessionId ?? 'none')}`,
    `message=${token(entry.clientMessageId ?? 'none')}`,
    `kind=${token(entry.kind)}`,
    `device=${token(entry.device)}`,
    `reason=${entry.reason}`,
    ...(entry.via ? [`via=${token(entry.via)}`] : [])
  ]
  return `${at.toISOString()} custom-acp author ${fields.join(' ')}\n`
}

let writer: { path: string; log: BoundedLogFileWriter } | null = null

function logFor(path: string): BoundedLogFileWriter {
  if (writer?.path !== path) {
    writer?.log.close()
    writer = {
      path,
      log: createBoundedLogFileWriter({
        filePath: path,
        maxBytes: 1024 * 1024,
        maxFiles: 2,
        batchWindowMs: 200,
        formatDroppedLine: (count) =>
          `${new Date().toISOString()} custom-acp author dropped=${count}\n`
      })
    }
  }
  return writer.log
}

/** Records one custom ACP turn's author origin; never fails the send. */
export function logAcpAuthorOrigin(
  entry: { sessionId?: string; clientMessageId?: string; kind: string } & AcpAuthorOrigin
): void {
  try {
    const line = formatAcpAuthorLine(entry, new Date())
    console.info(`[custom-acp] ${line.trimEnd()}`)
    if (hasAppEnvironment()) {
      logFor(join(getAppEnvironment().getPath('userData'), CUSTOM_ACP_AUTHOR_LOG_FILE)).write(line)
    }
  } catch (error) {
    console.warn('[custom-acp] could not log a turn author', error)
  }
}

/** Resolves once every line logged so far is on disk (tests). */
export async function flushAcpAuthorLogForTests(): Promise<void> {
  await writer?.log.flush()
}
