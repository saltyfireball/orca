// Fork hooks for BotNeedsYouSection.tsx (BAD-1986: the item title drawn with its hidden characters
// marked). That upstream file sits at max-lines, so the hook and the group name import come through
// this module's one namespace import (since v1.4.317).
export { forkShownText } from '../../../../shared/fork/question-visible-text'
export { botItemGroupName } from '../../../../shared/bots/items/bot-item-status-name'
