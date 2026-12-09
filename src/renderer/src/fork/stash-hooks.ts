// Fork hook for NativeChatComposerPane (FORK.md "Prompt stash", SLRM-2397). That upstream file sits
// at max-lines, so its key-down hook import comes through here with the fork's: one import line,
// no added lines (BAD-1640).
export { useNativeChatComposerKeyDown } from '@/components/native-chat/composer/editor/use-native-chat-composer-keydown'
export { forkWithPromptStashKey } from './prompt-stash/fork-prompt-stash'
