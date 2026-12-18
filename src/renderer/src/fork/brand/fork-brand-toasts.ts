// Blackfish branding (BAD-1950, FORK.md "Blackfish everywhere the product is named"): a toast built
// from an English error or literal outside the catalog ("Update Orca on this host") names the
// product Blackfish. Translated text is already branded; branding it again changes nothing.
import { toast } from 'sonner'
import { forkBrandText } from '../../../../shared/fork/brand/fork-brand'

const KINDS = ['success', 'error', 'info', 'warning', 'message', 'loading'] as const
type ToastKind = (typeof KINDS)[number]
type ToastFn = (message: unknown, data?: unknown) => string | number

function brand<T>(value: T): T {
  return (typeof value === 'string' ? forkBrandText(value) : value) as T
}

function brandData<T>(data: T): T {
  if (!data || typeof data !== 'object' || !('description' in data)) {
    return data
  }
  return { ...data, description: brand((data as { description: unknown }).description) }
}

let installed = false

/** Wraps sonner's toast kinds once; a bare `toast(text)` is left as upstream wrote it. */
export function installForkBrandToasts(): void {
  if (installed) {
    return
  }
  installed = true
  const target = toast as unknown as Record<ToastKind, ToastFn>
  for (const kind of KINDS) {
    const original = target[kind]
    target[kind] = (message, data) => original(brand(message), brandData(data))
  }
}
