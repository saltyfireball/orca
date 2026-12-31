import { defineFixture } from '../../component-fixtures/component-fixture'
import { NativeChatApprovalCard } from '../../components/native-chat/prompts/NativeChatApprovalCard'

const card = (forkSessionAllows: string[]): React.JSX.Element => (
  <NativeChatApprovalCard
    approval={{
      title: 'Allow Bash?',
      toolName: 'Bash',
      description: 'Run the unit tests',
      detail: '{"command":"npm test -- parser"}',
      forkSessionAllows,
      options: [
        { label: 'Allow', send: 'allow' },
        { label: 'Allow for this session', send: 'allowForSession' },
        { label: 'Deny', send: 'deny', declines: true }
      ]
    }}
    onChoose={() => {}}
    onCancel={() => {}}
  />
)

const MANY = [
  'Bash commands starting with: npm test',
  'Bash commands starting with: git status',
  'Bash commands matching: git * main',
  'Read in the folder: /workspace/data',
  'Work in the folder: /workspace/docs',
  'Every use of mcp__notes__add'
]

export const rules = defineFixture({
  width: 640,
  render: () => (
    <div className="space-y-3">
      {card(['Bash commands starting with: npm test', 'Work in the folder: /workspace/docs'])}
      {card([])}
      {card(MANY)}
    </div>
  )
})

export const manyOpen = defineFixture({
  width: 640,
  render: () => card(MANY),
  interact: (frame) => frame.querySelector<HTMLButtonElement>('[aria-expanded]')?.click()
})
