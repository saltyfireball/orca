// Blackfish branding (BAD-1950): every string the desktop app, its server and the web client
// translate passes through this i18next post-processor, so menus, dialogs, notifications, settings
// and help name Blackfish in every locale (each catalog keeps "Orca" untranslated).
import type { i18n as I18nInstance, InitOptions, PostProcessorModule } from 'i18next'
import { forkBrandTextKeeping } from './fork-brand'

export const FORK_BRAND_POST_PROCESSOR = 'forkBrand'

/** Keys that credit or name upstream Orca itself (its docs, Discord, X), kept as written. */
const KEEP_KEY_PREFIXES = ['fork.credits.', 'fork.upstream.']
const KEEP_KEYS = new Set([
  // The notices list Orca's license by name.
  'fork.thirdPartyNotices.description',
  // A host on upstream's cloud, named beside Blackfish Cloud.
  'fork.hostCloud.orca',
  // The provider choice "Orca" (upstream's hosts).
  'fork.stablyCloud.orca'
  // The GitHub star prompts star Blackfish's repository (BAD-1953), so they are branded too.
])

// i18next's own options; any other string option is a value interpolated into the text.
const NOT_VALUES = new Set(['lng', 'lngs', 'fallbackLng', 'ns', 'context', 'keySeparator'])

export function forkBrandKeepsKey(key: string): boolean {
  return KEEP_KEYS.has(key) || KEEP_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))
}

function interpolatedValues(options: object | undefined): string[] {
  if (!options) {
    return []
  }
  const replace = (options as { replace?: unknown }).replace
  const source = (replace && typeof replace === 'object' ? replace : options) as Record<
    string,
    unknown
  >
  const values: string[] = []
  for (const [name, value] of Object.entries(source)) {
    if (typeof value === 'string' && !NOT_VALUES.has(name) && !name.startsWith('defaultValue')) {
      values.push(value)
    }
  }
  return values
}

/** The translated value with the product name as Blackfish, for the key it was looked up by. */
export function forkBrandTranslation(
  value: string,
  keys: string | readonly string[],
  options?: object
): string {
  const list = typeof keys === 'string' ? [keys] : keys
  if (list.some(forkBrandKeepsKey)) {
    return value
  }
  return forkBrandTextKeeping(value, interpolatedValues(options))
}

const forkBrandPostProcessor: PostProcessorModule = {
  type: 'postProcessor',
  name: FORK_BRAND_POST_PROCESSOR,
  process: (value, key, options) => {
    if (typeof value !== 'string') {
      return value
    }
    // Every t() call runs this, so a throw here would take down whatever surface rendered it.
    try {
      return forkBrandTranslation(value, key, options)
    } catch {
      return value
    }
  }
}

/** Registers the post-processor on an instance before init; returns the init option that runs it. */
export function forkBrandI18nInit(i18n: I18nInstance): Pick<InitOptions, 'postProcess'> {
  i18n.use(forkBrandPostProcessor)
  return { postProcess: [FORK_BRAND_POST_PROCESSOR] }
}
