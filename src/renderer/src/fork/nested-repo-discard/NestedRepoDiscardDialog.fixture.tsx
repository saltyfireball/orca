import { defineFixture } from '@/component-fixtures/component-fixture'
import {
  nestedRepoDiscardMessage,
  readNestedRepoDiscardRefusal
} from '#shared/fork/nested-repo-discard'
import { NestedRepoDiscardDialog } from './NestedRepoDiscardDialog'

const refusal = nestedRepoDiscardMessage('tools/clone/', [
  {
    path: 'tools/clone',
    work: ['uncommitted changes', 'commits or a stash on no remote: 1a2b3c4 Add a made-up page']
  }
])

export const oneClone = defineFixture({
  width: 520,
  render: () => (
    <NestedRepoDiscardDialog
      refusals={[readNestedRepoDiscardRefusal(refusal) ?? '']}
      onCancel={() => {}}
      onConfirm={() => {}}
    />
  )
})
