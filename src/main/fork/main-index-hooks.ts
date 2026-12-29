// The fork's desktop app hooks, called by src/main/index.ts right after upstream's quit handlers.
// That upstream file sits at max-lines, so they ride its quit handler call (BAD-1640; since the
// v1.4.310 merge, through the import of `installMainProcessQuitHandlers` from here).
// BAD-2151: this file is loaded before the app is ready, so it imports only what must run by then.
// Everything else goes in main-app-hooks.ts; fork-main-chunk-budget.test.mjs counts what loads here.
import { app } from 'electron'
import { installMainProcessQuitHandlers as installUpstreamQuitHandlers } from '../startup/quit/main-process-quit'
import { installForkNativeBrandText } from './brand/fork-native-brand-text'
import { dropInheritedOsc7577Token } from './program-resume/osc7577-token-env'

/** Upstream's quit handlers, then the fork's app hooks, for index.ts's one call. Resolves once every
 *  hook is installed: index.ts waits for it before it starts anything (the store, the runtime, a
 *  window), so no agent or paired device can act before the fork's safety hooks are on. */
export function installMainProcessQuitHandlers(): Promise<void> {
  installUpstreamQuitHandlers()
  // BAD-1230: before any pane or ssh process starts.
  dropInheritedOsc7577Token()
  // BAD-1950: native dialogs and notification titles say Blackfish.
  installForkNativeBrandText()
  return app
    .whenReady()
    .then(() => import('./main-app-hooks'))
    .then(({ installForkMainApp }) => installForkMainApp())
}
