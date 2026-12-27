// Limit resume (FORK.md, SLRM-2309): this process's settings and the continue cap read from them. Its
// own light file (BAD-2143), because the usage-limit disposition is in the journal worker's bundle.
import {
  readLimitResumeSettings,
  type LimitResumeSettings,
  type LimitResumeSettingsSource
} from '../../../shared/fork/limit-resume'
import { USAGE_LIMIT_CONTINUE_CHAIN_LIMIT } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'

let readSettings: () => LimitResumeSettingsSource = () => null

/** The service hands the hooks this process's settings at start-up. */
export function setForkLimitResumeSettingsReader(read: () => LimitResumeSettingsSource): void {
  readSettings = read
}

export function forkLimitResumeSettings(): LimitResumeSettings {
  return readLimitResumeSettings(readSettings())
}

/** Hook: the most automatic continues in a row; never more than stock counts. */
export function forkUsageLimitChainLimit(): number {
  return Math.min(forkLimitResumeSettings().maxTries, USAGE_LIMIT_CONTINUE_CHAIN_LIMIT)
}
