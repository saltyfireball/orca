import { defineFixture } from '../../component-fixtures/component-fixture'
import { SkillShareKeyNotice } from './SkillShareKeyNotice'

export const keyAndEnvFile = defineFixture({
  width: 520,
  render: () => (
    <SkillShareKeyNotice
      preview={{
        keys: [
          { path: 'deploy-helper/scripts/run.sh', line: 3, kind: 'GitHub token' },
          { path: 'deploy-helper/notes.md', line: 9, kind: 'password or token' }
        ],
        leftOutEnvFiles: ['deploy-helper/.env']
      }}
      onIncludeEnvFiles={() => {}}
    />
  )
})
