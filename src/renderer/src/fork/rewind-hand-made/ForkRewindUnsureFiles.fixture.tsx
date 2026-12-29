import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  createNativeChatRewindDialogController,
  NativeChatRewindDialogHost
} from '../../components/native-chat/messages/actions/NativeChatRewindDialog'

const controller = createNativeChatRewindDialogController()

export const inRewindDialog = defineFixture({
  setup: () => {
    void controller.open('user-1', async () => ({
      canRestoreFiles: true,
      filesUnsure: [
        { path: 'notes/todo.txt', deletes: true },
        { path: 'src/settings.ts', deletes: false }
      ],
      filesUnsureMore: 3,
      filesAgentMade: ['docs/guide.txt', 'src/parser.ts']
    }))
  },
  render: () => <NativeChatRewindDialogHost controller={controller} />
})
