// BAD-1471 (FORK.md "Where work happens"): a chat's screen opens the workers and chats its Markdown
// names (`dispatch:`, `orca_session_id:` and `chat:` links, and bare Dispatch ids); elsewhere they stay
// plain words.
import { createContext } from 'react'
import type { ForkWorkLinkTarget } from '../../../../../src/shared/fork/work-place'

export type MobileMarkdownWorkOpen = (target: ForkWorkLinkTarget) => void

export const MobileMarkdownWorkLinkContext = createContext<MobileMarkdownWorkOpen | null>(null)
