// BAD-1969 (FORK.md "Screen share mode"): while the mode is on, the window's text secrets are
// painted over and a small notice says so, with the switch to turn it off.
import { useEffect } from 'react'
import { MonitorUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { startScreenShareHighlights } from './screen-share-highlights'
import { setForkScreenShare, useForkScreenShare } from './screen-share-mode'
import './screen-share.css'

export function ForkScreenShareHost(): React.JSX.Element | null {
  const t = useTranslate()
  const on = useForkScreenShare()
  useEffect(() => (on ? startScreenShareHighlights(document.body) : undefined), [on])
  if (!on) {
    return null
  }
  return (
    <div
      role="status"
      className="fixed bottom-3 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-popover px-3 py-1 text-xs text-muted-foreground shadow-xs"
    >
      <MonitorUp aria-hidden className="size-3.5" />
      <span>
        {t('fork.screenShare.notice', 'Screen share mode: keys and pairing codes are hidden')}
      </span>
      <Button variant="ghost" size="xs" onClick={() => setForkScreenShare(false)}>
        {t('fork.screenShare.turnOff', 'Turn off')}
      </Button>
    </div>
  )
}
