// Fork (BAD-949): main-process-ready-foundation.ts loads the serve keychain guard through here, so
// the guard learns whether this is a packaged build (a dev run has a desktop to answer a prompt)
// without an added line in that upstream file, which sits at its line limit (BAD-1640).
import { app } from 'electron'
import { withholdUnreachableKeychainForServe as withhold } from '../host/serve-keychain-guard'

export function withholdUnreachableKeychainForServe(
  deps: Parameters<typeof withhold>[0] = {}
): Promise<void> {
  return withhold({ ...deps, packaged: app.isPackaged })
}
