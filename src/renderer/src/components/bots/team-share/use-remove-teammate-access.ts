// Removing a teammate's access: one copy, one skip setting and one removal for every entry point. The
// Settings list asks in the app's confirm; the Share dialog draws the same confirm in place.
import { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/lib/confirmation/confirmation-skip-preference'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { forkUnknownMakerNote } from '@/fork/removed-teammate-links/unknown-maker-links'
import { removeBotTeamShare } from './bot-team-share-rpc'

export type RemovableTeammate = { shareId: string; name: string }

export type RemoveAccessCopy = { title: string; description: string; confirmLabel: string }

export type TeammateAccessRemoval = {
  copy: (person: RemovableTeammate) => RemoveAccessCopy
  /** Whether Remove access asks first; off once Don't ask again was ticked. */
  asks: () => boolean
  /** Removes now; resolves true once the host removed them. `dontAskAgain` saves the skip. */
  remove: (person: RemovableTeammate, dontAskAgain?: boolean) => Promise<boolean>
  /** Asks in the app's confirm unless skipped, then removes; false if kept or it failed. */
  confirmAndRemove: (person: RemovableTeammate) => Promise<boolean>
}

const firstNameOf = ({ name }: RemovableTeammate): string => name.trim().split(/\s+/)[0] || name

const asksFirst = (): boolean => !useAppStore.getState().settings?.skipRemoveAccessConfirm

export function useRemoveTeammateAccess(
  bot: Pick<Bot, 'id' | 'hostId' | 'name' | 'telegramBots' | 'larkApps'>
): TeammateAccessRemoval {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const { telegramBots, larkApps } = bot
  const copy = useCallback(
    (person: RemovableTeammate): RemoveAccessCopy => {
      const firstName = firstNameOf(person)
      // Fork (BAD-2218): the links it leaves, whose maker nobody recorded.
      const links = forkUnknownMakerNote({ telegramBots, larkApps }, firstName)
      const body = t(
        'bots.teamShare.removeAccess.body',
        '{{firstName}} loses access to {{agent}} and their devices are disconnected from it. Their workspace on your computer closes, including its terminals, and automations made for them are paused. Their chats stay.',
        { firstName, agent: bot.name }
      )
      return {
        title: t('bots.teamShare.removeAccess.title', 'Remove {{name}}’s access?', {
          name: person.name
        }),
        description: links ? `${body} ${links}` : body,
        confirmLabel: t('bots.teamShare.removeAccess.confirm', 'Remove access')
      }
    },
    [bot.name, larkApps, t, telegramBots]
  )
  const remove = useCallback(
    (person: RemovableTeammate, dontAskAgain = false): Promise<boolean> => {
      // Fork (BAD-2218): with the confirm off, the links it leaves are named after the removal.
      const links = asksFirst() ? null : forkUnknownMakerNote(bot, firstNameOf(person))
      if (dontAskAgain) {
        persistConfirmationSkipPreference('skipRemoveAccessConfirm')
      }
      return removeBotTeamShare(bot, person.shareId).then(
        () => {
          if (links) {
            toast.info(links)
          }
          return true
        },
        (error: unknown) => {
          toast.error(errorMessage(error))
          return false
        }
      )
    },
    [bot]
  )
  return useMemo(() => {
    return {
      copy,
      asks: asksFirst,
      remove,
      confirmAndRemove: async (person) => {
        let dontAskAgain = false
        const confirmed =
          !asksFirst() ||
          (await confirm({
            ...copy(person),
            confirmVariant: 'destructive',
            dontAskAgain: {
              onConfirmed: () => {
                dontAskAgain = true
              }
            }
          }))
        return confirmed ? remove(person, dontAskAgain) : false
      }
    }
  }, [confirm, copy, remove])
}
