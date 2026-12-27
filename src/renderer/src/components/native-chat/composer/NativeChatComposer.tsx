import { NativeChatTextAttachmentScope } from '../media/text/NativeChatTextAttachments'
import { forwardRef } from 'react'
import { NativeChatComposerPane } from './NativeChatComposerPane'
import { useNativeChatComposerStructuredTransport } from './submit/native-chat-structured-composer-transport'
import type { NativeChatComposerProps } from './native-chat-composer-types'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import {
  ForkCacheColdCue,
  useForkComposerHandleRef
} from '../../../fork/cache-cold/ForkCacheColdCue'
import { ForkBoardTray } from '../../../fork/letters/ForkBoardTray'

export const NativeChatComposer = forwardRef<NativeChatComposerHandle, NativeChatComposerProps>(
  function NativeChatComposer(props, ref): React.JSX.Element {
    // Fork (SLRM-2103): the cache-cold cue sits above the pane and sends through its handle.
    const [paneRef, handle] = useForkComposerHandleRef(ref)
    const structuredTransport = useNativeChatComposerStructuredTransport(
      props.structuredTransport,
      !props.editSession && !props.launchPrompt && !props.workspacePending
    )
    return (
      <NativeChatTextAttachmentScope enabled draftScopeKey={props.draftScopeKey ?? props.paneKey}>
        {/* Fork (SLRM-2389): this chat's open asks on the board, above the message box. */}
        <ForkBoardTray sessionId={props.structuredTransport?.sessionId} />
        <ForkCacheColdCue composer={props} handle={handle} />
        <NativeChatComposerPane
          {...props}
          structuredTransport={structuredTransport}
          ref={paneRef}
        />
      </NativeChatTextAttachmentScope>
    )
  }
)
