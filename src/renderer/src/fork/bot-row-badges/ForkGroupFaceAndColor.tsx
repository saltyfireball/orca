// Upstream's face cluster at the top of the group members dialog, with the fork's sidebar color
// setting under it (FORK.md "Bot row colors"). One line in BotGroupMembersDialog.tsx, which sits at
// max-lines (v1.4.313 merge); the cluster markup is upstream's, unchanged.
import { BotGroupFaceCluster } from '@/components/bots/groups/BotGroupFaceCluster'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/groups/bot-group'
import { ForkGroupRowColorSetting } from './ForkBotColorMenu'

export function ForkGroupFaceAndColor({
  group,
  members
}: {
  group: BotGroup
  members: readonly Bot[]
}): React.JSX.Element {
  return (
    <>
      <div className="flex h-32 items-center justify-center">
        <BotGroupFaceCluster members={members} />
      </div>
      <ForkGroupRowColorSetting group={group} />
    </>
  )
}
