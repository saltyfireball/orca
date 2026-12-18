import { createElement } from 'react'
import type { LucideProps } from 'lucide-react'
// BAD-1950: Blackfish's mark (FORK.md "Blackfish art").
import { FORK_BRAND_MARK_URL as logo } from '@/fork/brand/fork-brand-art'
import { cn } from '@/lib/class-names'

export function OrcaLogoSettingsIcon({ className }: LucideProps): React.JSX.Element {
  return createElement('img', {
    src: logo,
    alt: '',
    'aria-hidden': true,
    className: cn('object-contain invert dark:invert-0', className)
  })
}
