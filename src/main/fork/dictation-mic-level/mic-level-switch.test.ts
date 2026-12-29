// BAD-2138: Chromium's gain control turns the system microphone down for a capture that asks for
// autoGainControl, and leaves it down. The start step hands Chromium the switch that stops it.
import { expect, it, vi } from 'vitest'

const { switches } = vi.hoisted(() => ({ switches: new Map<string, string>() }))
vi.mock('electron', () => ({
  app: {
    commandLine: {
      getSwitchValue: (name: string) => switches.get(name) ?? '',
      appendSwitch: (name: string, value = '') => switches.set(name, value)
    },
    getPath: () => '/unused-test-path',
    on: () => {}
  }
}))

it('starts Chromium with the input volume adjustment off, beside a list the person passed', async () => {
  const { configureDisabledChromiumFeatures } = await import('../../startup/configure-process')
  switches.set('disable-features', 'SomeFeature')
  configureDisabledChromiumFeatures()
  const off = switches.get('disable-features')?.split(',')
  expect(off).toContain('WebRtcAllowInputVolumeAdjustment')
  expect(off).toContain('SomeFeature')
})
