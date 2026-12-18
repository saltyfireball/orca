// BAD-1969 (FORK.md "Screen share mode"): the command palette entry that turns the mode on or off.
// The stock catalog caches its entries per language, so one entry toggles.
import { MonitorUp } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { CmdJQuickAction } from '@/components/cmd-j/quick-actions'
import { forkScreenShareOn, setForkScreenShare } from './screen-share-mode'

export function getForkScreenShareQuickActions(): CmdJQuickAction[] {
  const title = translate('fork.screenShare.palette', 'Screen share mode: turn on or off')
  return [
    {
      id: 'fork-screen-share',
      kind: 'action',
      title,
      description: translate(
        'fork.screenShare.paletteDescription',
        'Hide keys, pairing codes and link secrets in chats, terminals and settings while you share your screen'
      ),
      icon: MonitorUp,
      verbKeywords: [
        title,
        translate('fork.screenShare.keywordBroadcast', 'broadcast'),
        translate('fork.screenShare.keywordStreaming', 'streaming'),
        translate('fork.screenShare.keywordPresent', 'present'),
        translate('fork.screenShare.keywordSecrets', 'hide secrets')
      ],
      isAvailable: () => ({ available: true }),
      run: async () => {
        setForkScreenShare(!forkScreenShareOn())
        return { status: 'ok' }
      }
    }
  ]
}
