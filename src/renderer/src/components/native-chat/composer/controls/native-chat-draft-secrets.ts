// BAD-1966: a draft holding a key of a known shape says so in the composer, and Remove takes it out
// before it is sent to the agent, its provider, the transcript and any share. A long paste is saved
// as a file the agent reads, so its token is flagged when pasted and Remove drops the whole paste.
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { findPastedSecrets } from '../../../../../../shared/fork/pasted-secrets'
import { NATIVE_CHAT_PASTED_TEXT_TOKEN } from '../../../../store/native-chat/drafts/native-chat-pasted-text-reference'
import type { NativeChatComposerNotice } from './native-chat-composer-notice'

// Per draft scope: the pasted-text tokens whose saved text holds a key.
const flaggedPastes = new Map<string, Set<string>>()
const listeners = new Set<() => void>()
const NONE: ReadonlySet<string> = new Set()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Marks a long paste staged as `token` when its text holds a key. */
export function flagNativeChatPastedSecret(scopeKey: string, token: string, text: string): void {
  if (findPastedSecrets(text).length === 0) {
    return
  }
  flaggedPastes.set(scopeKey, new Set([...(flaggedPastes.get(scopeKey) ?? []), token]))
  listeners.forEach((listener) => listener())
}

export type NativeChatDraftSecrets = {
  /** The env names of the keys found, once each, in order. */
  envNames: string[]
  /** The key runs and flagged pastes, as text: a dismissal holds until this changes. */
  fingerprint: string
}

/** The keys a draft holds, in its own text or in a flagged paste still in it; null for none. */
export function nativeChatDraftSecrets(
  draft: string,
  flagged: ReadonlySet<string> = NONE
): NativeChatDraftSecrets | null {
  const runs = findPastedSecrets(draft).map((match) => ({
    envName: match.envName,
    text: draft.slice(match.start, match.end)
  }))
  const pastes = [...flagged].filter((token) => draft.includes(token))
  if (runs.length === 0 && pastes.length === 0) {
    return null
  }
  return {
    envNames: [...new Set(runs.map((run) => run.envName))],
    fingerprint: [...runs.map((run) => run.text), ...pastes].join('\n')
  }
}

/** The draft with every key run and every flagged paste token taken out. */
export function removeNativeChatDraftSecrets(
  draft: string,
  flagged: ReadonlySet<string> = NONE
): string {
  let kept = draft
    .split(NATIVE_CHAT_PASTED_TEXT_TOKEN)
    .filter((part, index) => index % 2 === 0 || !flagged.has(part))
    .join('')
  // Last first, so earlier places stay right.
  for (const match of findPastedSecrets(kept).toReversed()) {
    kept = kept.slice(0, match.start) + kept.slice(match.end)
  }
  return kept
}

function secretNoticeText(envNames: readonly string[], t: Translate): string {
  const named = envNames.join(', ')
  return named
    ? t(
        'components.native-chat.composer.secretInDraft',
        'This message holds what looks like a secret key ({{names}}). Sent, it goes to the agent and its provider and stays in the transcript and in shares.',
        { names: named }
      )
    : t(
        'components.native-chat.composer.secretInPaste',
        'A pasted text in this message holds what looks like a secret key. Sent, it goes to the agent and its provider and stays with the chat.'
      )
}

/** The composer's line for a key in its draft, with Remove; dismissed, it holds until the keys change. */
export function useNativeChatDraftSecretNotice(
  scopeKey: string | undefined,
  draft: string,
  setDraft: ((next: (previous: string) => string) => void) | undefined
): NativeChatComposerNotice | null {
  const t = useTranslate()
  const flagged = useSyncExternalStore(subscribe, () =>
    scopeKey ? (flaggedPastes.get(scopeKey) ?? NONE) : NONE
  )
  const found = useMemo(
    () => (setDraft ? nativeChatDraftSecrets(draft, flagged) : null),
    [draft, flagged, setDraft]
  )
  const [dismissed, setDismissed] = useState<string | null>(null)
  const remove = useCallback(() => {
    setDraft?.((previous) => removeNativeChatDraftSecrets(previous, flagged))
    if (scopeKey) {
      flaggedPastes.delete(scopeKey)
      listeners.forEach((listener) => listener())
    }
  }, [flagged, scopeKey, setDraft])
  return useMemo(
    () =>
      found && found.fingerprint !== dismissed
        ? {
            key: 'draft-secret',
            kind: 'secret',
            text: secretNoticeText(found.envNames, t),
            action: {
              label: t('components.native-chat.composer.removeSecret', 'Remove key'),
              primary: true,
              onClick: remove
            },
            onDismiss: () => setDismissed(found.fingerprint)
          }
        : null,
    [dismissed, found, remove, t]
  )
}
