// Agent guards (BAD-1476, FORK.md "Spend caps for every agent"): the names of the guards' files in
// the app's data folder. Shared so the command guards can refuse an agent's move or delete of them.

/** Pauses, a chat's and a Run's caps, and the spend a resume set aside. */
export const AGENT_GUARDS_FILE = 'fork-agent-guards.json'
/** The automations' own caps. */
export const AUTOMATION_CAPS_FILE = 'fork-automation-caps.json'
/** The last copy Orca wrote of each, kept beside it so a moved, deleted or changed file is restored. */
export const AGENT_GUARDS_LATCH_FILE = 'fork-guard-latch.json'
export const AUTOMATION_CAPS_LATCH_FILE = 'fork-caps-latch.json'
/** BAD-2210: each chat's count of wakes with no person, what is held, and the owner's limits. */
export const WAKE_LIMIT_FILE = 'fork-wake-limit.json'
export const WAKE_LIMIT_LATCH_FILE = 'fork-wake-limit-latch.json'
