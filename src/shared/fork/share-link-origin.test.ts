// BAD-1895: the share links the renderer writes, parses and shows follow the provider: Blackfish's
// share host (the configured domain, or a share override) while it is chosen, upstream's otherwise.
import { describe, expect, it } from 'vitest'
import {
  blackfishShareLinkExample,
  blackfishShareLinkHost,
  shareLinkFor
} from './share-link-origin'
import { parseBotShareId, parseSkillShareId } from '../skills/sharing/skill-share-link'

const BLACKFISH = { forkCloudProvider: 'blackfish', forkCloudDomain: 'blackfish.example' }

describe('share links follow the provider', () => {
  it('orca keeps upstream links and wording, as before', () => {
    for (const settings of [{ forkCloudProvider: 'orca' }, { forkStablyCloudEnabled: true }]) {
      expect(shareLinkFor(settings, 'skills', 'abc')).toBe('https://app.orca.dev/skills/share/abc')
      expect(blackfishShareLinkHost(settings)).toBeNull()
      expect(blackfishShareLinkExample(settings, 'bots')).toBeNull()
    }
  })

  it('blackfish writes, shows and parses links on share.<domain> from settings alone', () => {
    const link = shareLinkFor(BLACKFISH, 'skills', 'abc')
    expect(link).toBe('https://share.blackfish.example/skills/share/abc')
    const host = blackfishShareLinkHost(BLACKFISH)
    expect(host).toBe('share.blackfish.example')
    expect(parseSkillShareId(link, host)).toBe('abc')
    expect(parseBotShareId('https://share.blackfish.example/bots/share/b-1', host)).toBe('b-1')
    expect(blackfishShareLinkExample(BLACKFISH, 'bots')).toBe(
      'https://share.blackfish.example/bots/share/…'
    )
    // Without the provider's host (no domain built in), the link is not read.
    expect(parseSkillShareId(link)).toBeNull()
  })

  it('a share override names the host; another host still never parses', () => {
    const settings = { ...BLACKFISH, forkCloudShareUrl: 'https://links.self-hosted.example' }
    const host = blackfishShareLinkHost(settings)
    expect(shareLinkFor(settings, 'bots', 'x')).toBe(
      'https://links.self-hosted.example/bots/share/x'
    )
    expect(parseBotShareId('https://links.self-hosted.example/bots/share/x', host)).toBe('x')
    expect(parseBotShareId('https://share.other.example/bots/share/x', host)).toBeNull()
    expect(parseBotShareId('http://links.self-hosted.example/bots/share/x', host)).toBeNull()
  })

  it('blackfish with no domain, or none, falls back to upstream text and adds no host', () => {
    for (const settings of [{ forkCloudProvider: 'blackfish' }, { forkCloudProvider: 'none' }]) {
      expect(shareLinkFor(settings, 'skills', 'abc')).toBe('https://app.orca.dev/skills/share/abc')
      expect(blackfishShareLinkHost(settings)).toBeNull()
    }
  })
})
