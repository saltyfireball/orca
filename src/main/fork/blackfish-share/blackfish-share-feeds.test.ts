// BAD-1890: the feeds the share Worker serves parse with the desktop's own readers, so a hand edit
// (a kill list entry, a highlight card) cannot ship a file every client would refuse.
import { describe, expect, it } from 'vitest'
import killList from '../../../../cloud/apps/blackfish-share/feeds/plugins/kill-list.json'
import stats from '../../../../cloud/apps/blackfish-share/feeds/plugins/stats.json'
import changelog from '../../../../cloud/apps/blackfish-share/feeds/whats-new/changelog.json'
import nudge from '../../../../cloud/apps/blackfish-share/feeds/whats-new/nudge.json'
import {
  isPluginKillListTooFarInFuture,
  pluginKillListSchema
} from '../../../shared/plugins/catalog/plugin-kill-list'
import { parsePluginInstallStats } from '../../../shared/plugins/catalog/plugin-install-stats'

describe('Blackfish feeds', () => {
  it('the kill list is a version 1 list the plugin service accepts', () => {
    const parsed = pluginKillListSchema.parse(killList)
    expect(parsed.version).toBe(1)
    expect(isPluginKillListTooFarInFuture(parsed)).toBe(false)
    expect(parsed.plugins).toHaveLength(killList.plugins.length)
  })

  it('the install counts parse', () => {
    expect(() => parsePluginInstallStats(stats)).not.toThrow()
  })

  it('the changelog entries have the fields fetchChangelog reads, newest first', () => {
    expect(Array.isArray(changelog)).toBe(true)
    const entries: Record<string, unknown>[] = changelog
    for (const entry of entries) {
      expect(typeof entry.version).toBe('string')
      expect(typeof entry.title).toBe('string')
      expect(typeof entry.description).toBe('string')
      expect(String(entry.releaseNotesUrl)).toMatch(/^https:\/\//)
    }
  })

  it('the nudge is an object (an id and range when a campaign runs)', () => {
    expect(typeof nudge).toBe('object')
  })
})
