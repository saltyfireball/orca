// The translator for callers with no catalog (main, the CLI, agent text): the English with its
// {{slots}} filled in one pass, so a value holding "{{x}}" stays verbatim.
import { forkBrandTranslation } from '../fork/brand/fork-brand-i18n'

export type CopyTranslate = (
  key: string,
  fallback: string,
  values?: Record<string, unknown>
) => string

export const englishTranslate: CopyTranslate = (key, fallback, values) => {
  const template =
    values?.count === 1 && typeof values.defaultValue_one === 'string'
      ? values.defaultValue_one
      : fallback
  // Fork (BAD-1950): the product name is Blackfish; interpolated values stay verbatim.
  return forkBrandTranslation(
    template.replace(/\{\{(\w+)\}\}/g, (slot, name: string) =>
      values && Object.hasOwn(values, name) ? String(values[name]) : slot
    ),
    key,
    values
  )
}
