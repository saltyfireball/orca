// Fork (BAD-1895): the skill and bot share links the renderer writes, parses and shows follow the
// cloud provider (src/shared/fork/share-link-origin.ts): Blackfish's share host while it is chosen,
// upstream's otherwise.
import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  blackfishShareLinkExample,
  blackfishShareLinkHost,
  shareLinkFor,
  type ShareLinkKind
} from '../../../../shared/fork/share-link-origin'

export type ForkShareLinks = {
  /** The provider's share host a pasted link may name, or null (parseSkillShareId's extraHost). */
  host: string | null
  link: (kind: ShareLinkKind, id: string) => string
  /** A paste field's example on Blackfish's host, or null to keep upstream's translated text. */
  example: (kind: ShareLinkKind) => string | null
}

export function useForkShareLinks(): ForkShareLinks {
  const settings = useAppStoreKey('settings')
  return useMemo(
    () => ({
      host: blackfishShareLinkHost(settings),
      link: (kind, id) => shareLinkFor(settings, kind, id),
      example: (kind) => blackfishShareLinkExample(settings, kind)
    }),
    [settings]
  )
}
