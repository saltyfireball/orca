// Fork test (SLRM-2309): a continuing stop stays for as long as the host publishes it. Kept apart from
// upstream's usage-limit stop tests, which upstream cut from its suite.
import { expect, it } from 'vitest'
import enRuntimeRequired from '../../renderer/src/i18n/en-runtime-required.json'
import { createOrcaI18n } from '../i18n/orca-i18n-instance'
import { usageLimitStopOf, usageLimitStopText } from './core/bot-usage-limit-stop'

const RESET = 2_000_000

it('keeps a continuing stop past its time for as long as the host publishes it', () => {
  const cut = { turnItemId: 't', resetsAt: RESET, state: 'scheduled' } as const
  expect(usageLimitStopOf({ usageLimitContinue: cut }, RESET + 16 * 3_600_000)).toEqual({
    at: RESET,
    auto: true
  })
})

// BAD-707's row copy is fork copy under a fork key, so the English the desktop ships (which wins over
// an inline default) cannot put upstream's "Continues at" back. BAD-1639: an upstream merge once did.
it('says a scheduled continue in the fork words with the English the desktop ships', () => {
  const { translate } = createOrcaI18n({
    loadCatalog: () => undefined,
    englishResources: enRuntimeRequired
  })
  expect(usageLimitStopText(translate, { at: RESET, auto: true })).toMatch(
    /^Paused: usage limit, continues at \S/
  )
})
