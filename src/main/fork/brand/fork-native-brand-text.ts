// Blackfish branding (BAD-1950, FORK.md "Blackfish everywhere the product is named"): native dialogs
// and notification titles name the product Blackfish even when upstream builds their text in code
// instead of the catalog, so a new upstream dialog is branded with no edit. A notification's body
// often quotes an agent and is left as written.
import { dialog, Notification } from 'electron'
import { forkBrandText } from '../../../shared/fork/brand/fork-brand'

const DIALOG_TEXT_KEYS = ['title', 'message', 'detail', 'checkboxLabel', 'buttonLabel'] as const

function brand<T>(value: T): T {
  return (typeof value === 'string' ? forkBrandText(value) : value) as T
}

/** A dialog's options with its shown text branded; a window argument passes through. */
export function forkBrandDialogOptions<T>(value: T): T {
  if (!value || typeof value !== 'object' || !('message' in value || 'title' in value)) {
    return value
  }
  const options: Record<string, unknown> = { ...(value as Record<string, unknown>) }
  for (const key of DIALOG_TEXT_KEYS) {
    options[key] = brand(options[key])
  }
  if (Array.isArray(options.buttons)) {
    options.buttons = options.buttons.map(brand)
  }
  return options as T
}

type DialogMethod = 'showMessageBox' | 'showMessageBoxSync' | 'showOpenDialog' | 'showSaveDialog'
const DIALOG_METHODS: readonly DialogMethod[] = [
  'showMessageBox',
  'showMessageBoxSync',
  'showOpenDialog',
  'showSaveDialog'
]

let installed = false

export function installForkNativeBrandText(): void {
  if (installed) {
    return
  }
  installed = true
  const target = dialog as unknown as Record<string, (...args: unknown[]) => unknown>
  for (const method of DIALOG_METHODS) {
    const original = target[method]?.bind(dialog)
    if (original) {
      target[method] = (...args: unknown[]) => original(...args.map(forkBrandDialogOptions))
    }
  }
  const showErrorBox = dialog.showErrorBox.bind(dialog)
  dialog.showErrorBox = (title, content) => showErrorBox(brand(title), brand(content))
  const show = Notification.prototype.show
  Notification.prototype.show = function showBranded(this: Notification): void {
    this.title = brand(this.title)
    this.subtitle = brand(this.subtitle)
    show.call(this)
  }
}
