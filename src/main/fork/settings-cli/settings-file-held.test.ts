// BAD-2102: an agent can edit ~/.orca/settings.json, so a key `orca settings` holds from agents is
// neither taken from that file nor written to it; an ordinary look setting still is.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  FORK_SETTINGS_NEEDS_PERSON_KEYS,
  FORK_SETTINGS_READ_ONLY_KEYS
} from '../../../shared/fork/settings-catalog/settings-access'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { PORTABLE_SETTING_KEYS } from '../../../shared/settings/settings-file/portable-settings'
import {
  SettingsFileService,
  type SettingsFileStore
} from '../../settings-file/settings-file-service'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-settings-file-held-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function memoryStore(settings: GlobalSettings): SettingsFileStore {
  let current = settings
  const listeners = new Set<(before: GlobalSettings, after: GlobalSettings) => void>()
  return {
    getSettings: () => current,
    updateSettings: (updates) => {
      const before = current
      current = { ...current, ...updates }
      listeners.forEach((listener) => listener(before, current))
      return current
    },
    parts: {
      preferences: {
        onSettingsApplied: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        }
      }
    }
  }
}

it('governs no key that is read-only or needs a person', () => {
  const held = new Set<string>([
    ...FORK_SETTINGS_READ_ONLY_KEYS,
    ...FORK_SETTINGS_NEEDS_PERSON_KEYS
  ])
  expect(PORTABLE_SETTING_KEYS.filter((key) => held.has(key))).toEqual([])
  expect(PORTABLE_SETTING_KEYS).toContain('theme')
})

it('leaves a held setting as it is when the file changes it, and applies the rest', async () => {
  const path = join(dir, 'settings.json')
  const store = memoryStore({
    ...getDefaultSettings(homedir()),
    theme: 'light',
    terminalScopeHistoryByWorktree: true,
    nativeChatPromptSuggestionsFallback: false
  })
  writeFileSync(
    path,
    JSON.stringify({
      theme: 'dark',
      terminalScopeHistoryByWorktree: false,
      nativeChatPromptSuggestionsFallback: true,
      // Upstream v1.4.323 (BAD-2108) names each setting in the file; a held one's new name is held too.
      'terminal.shellHistoryPerWorkspace': false,
      'chat.promptSuggestionsForOtherAgents': true
    })
  )
  const service = new SettingsFileService(store, path)
  await service.start()
  expect(store.getSettings()).toMatchObject({
    theme: 'dark',
    terminalScopeHistoryByWorktree: true,
    nativeChatPromptSuggestionsFallback: false
  })
  expect(service.getStatus().ignoredKeys).toEqual([
    'terminalScopeHistoryByWorktree',
    'nativeChatPromptSuggestionsFallback',
    'terminal.shellHistoryPerWorkspace',
    'chat.promptSuggestionsForOtherAgents'
  ])
  store.updateSettings({ terminalScopeHistoryByWorktree: false, theme: 'system' })
  await service.close()
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
    'appearance.theme': 'system',
    terminalScopeHistoryByWorktree: false,
    nativeChatPromptSuggestionsFallback: true,
    'terminal.shellHistoryPerWorkspace': false,
    'chat.promptSuggestionsForOtherAgents': true
  })
})
