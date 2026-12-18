// Blackfish branding on the phone (BAD-1950, FORK.md "Blackfish everywhere the product is
// named"): a Blackfish build (the provider and domain BAD-1892's identity reads) names the
// product Blackfish in every string it translates; any other build keeps upstream's words.
import { FORK_BRAND_NAME } from '../../../../src/shared/fork/brand/fork-brand'
import { forkBrandTranslation } from '../../../../src/shared/fork/brand/fork-brand-i18n'

/** Read literally so Expo inlines them at build time. */
export function isBlackfishMobileBuild(
  provider = process.env.EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER,
  domain = process.env.EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN
): boolean {
  return provider === 'blackfish' && Boolean(domain?.trim())
}

const BLACKFISH_BUILD = isBlackfishMobileBuild()

/** A translated string, branded on a Blackfish build. */
export function mobileForkBrandTranslation(
  value: string,
  key: string,
  options?: object,
  blackfish = BLACKFISH_BUILD
): string {
  return blackfish ? forkBrandTranslation(value, key, options) : value
}

/** The product name the onboarding header shows. */
export function mobileForkProductName(upstream: string, blackfish = BLACKFISH_BUILD): string {
  return blackfish ? FORK_BRAND_NAME : upstream
}
