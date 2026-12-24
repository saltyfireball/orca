import { defineFixture } from '../../component-fixtures/component-fixture'
import { ForkLostWorkDeleteConfirm } from './ForkLostWorkConfirm'

export const missingDrive = defineFixture({
  width: 720,
  render: () => (
    <ForkLostWorkDeleteConfirm
      pending={{
        stage: 'missing-drive',
        items: [
          {
            id: 'a',
            kind: 'missing-folder',
            risk: 'needs-look',
            reasons: ['folder-missing', 'drive-not-mounted'],
            repoId: 'r',
            repoName: 'demo',
            branch: 'feature/login',
            unmergedCommits: 0,
            unpushedCommits: 0,
            dirtyFiles: 0,
            lastCommitAt: null,
            missingDrive: { path: '/Volumes/Work Disk', state: 'not-mounted' }
          }
        ]
      }}
      busy={false}
      onConfirm={() => {}}
      onCancel={() => {}}
    />
  )
})
