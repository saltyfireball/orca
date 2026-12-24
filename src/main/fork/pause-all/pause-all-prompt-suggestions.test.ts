// BAD-2102: while Pause all is engaged no second agent guesses the owner's next message. The real
// setting gate the suggestion controller asks before every sample, with the real switch file.
import { mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }),
  hasAppEnvironment: () => paths.userData !== ''
}))

import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { structuredAgentSettingGates } from '../../runtime/agent-session/launch/structured-agent-setting-gates'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from './pause-all-state'

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-pause-suggestions-'))
  resetForkPauseAllCacheForTests()
})
afterEach(() => {
  rmSync(paths.userData, { recursive: true, force: true })
  paths.userData = ''
  resetForkPauseAllCacheForTests()
})

it('starts no suggestion agent while Pause all is on, and does again after', async () => {
  const settings = {
    ...getDefaultSettings(homedir()),
    nativeChatPromptSuggestions: true,
    nativeChatPromptSuggestionsFallback: true
  }
  const enabled = () =>
    structuredAgentSettingGates(() => settings).sidecarPromptSuggestions?.isEnabled()
  expect(enabled()).toBe(true)
  await writeForkPauseAll(true, { by: 'test' })
  expect(enabled()).toBe(false)
  await writeForkPauseAll(false, { by: 'test' })
  expect(enabled()).toBe(true)
})
