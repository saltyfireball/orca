// BAD-1679 (FORK.md "Fleet view"): the files in the app's data folder that decide who answers a
// hard-gated ask for the owner: the owner token's hash and the record of which owner's message
// released which ask. Shared so the command guards can refuse an agent's write of them.

/** The owner token's hash (BAD-737). */
export const OWNER_TOKEN_FILE = 'fork-owner-token.json'
/** Which owner's message released which hard-gated ask (BAD-1624). */
export const OWNER_QUOTE_USES_FILE = 'fork-owner-quote-uses.json'

export const OWNER_ANSWER_FILES = [OWNER_TOKEN_FILE, OWNER_QUOTE_USES_FILE] as const
