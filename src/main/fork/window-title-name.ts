// The window title names the app the person runs (BAD-1931, FORK.md "Sign-in prompts name the
// cloud provider"): upstream hardcodes "Orca" as the main window's title and as the suffix of a
// secondary window's ("Repo — Orca"), and the HTML <title> it overrides is "Orca" too, so a
// Blackfish build's title bar read Orca. A packaged build is Blackfish (FORK_PRODUCT_NAME, as
// forkPostReadyAppName names it); a dev run keeps the name its own identity gave the app.
import { app } from 'electron'
import { FORK_PRODUCT_NAME } from './app-name'

export function forkWindowAppName(): string {
  // Optional: tests that stand in Electron without `app`, or with an `app` that has no getName
  // (upstream's secondary-window-quit-close mock), get the product name. A vitest mock with no
  // `app` export throws on the read (upstream's desktop-window-host test, v1.4.315).
  try {
    if (!app || app.isPackaged || typeof app.getName !== 'function') {
      return FORK_PRODUCT_NAME
    }
    return app.getName() || FORK_PRODUCT_NAME
  } catch {
    return FORK_PRODUCT_NAME
  }
}

/** A secondary window's title, upstream's "{{title}} — Orca" with the app's own name. */
export function forkWindowTitleWithApp(
  translate: (key: string, fallback: string, values: Record<string, string>) => string,
  title: string
): string {
  return translate('fork.window.titleFormat', '{{title}} — {{app}}', {
    title,
    app: forkWindowAppName()
  })
}
