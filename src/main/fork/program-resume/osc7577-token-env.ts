// BAD-1230 (FORK.md "Program Resume (OSC 7577)"): the pane token's environment variable. Only a
// pane's own spawn env carries it; Orca's own ssh processes never do, so no SendEnv or SetEnv in a
// person's ssh config can forward it to another host. Keep this file free of imports: the ssh
// transport loads it.
export const OSC7577_TOKEN_ENV = 'OSC7577_TOKEN'

/** A copy of `env` without the pane token. */
export function withoutOsc7577Token<T extends Record<string, string | undefined>>(env: T): T {
  const copy = { ...env }
  delete copy[OSC7577_TOKEN_ENV]
  return copy
}

/** The token of the terminal this app was started in is never passed on (the protocol's rule). Called
 *  as the desktop app starts, before any child; orcad and the daemons drop it with the inherited
 *  identity keys (inherited-orca-identity-env.ts). */
export function dropInheritedOsc7577Token(): void {
  delete process.env[OSC7577_TOKEN_ENV]
}
