import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ForkBrowserTabAskSetting } from './ForkBrowserTabAskSetting'

export const allowedSites = defineFixture({
  width: 640,
  setup: () => {
    const grants = [
      { id: '1', site: 'bank.example', who: 'Chat "Pay the invoices"', allowedAt: 1 },
      { id: '2', site: 'mail.example', who: 'The agent in terminal "tests"', allowedAt: 1 }
    ]
    window.api.runtime.call = async () => ({
      id: 'fixture',
      ok: true,
      result: { grants },
      _meta: { runtimeId: 'fixture' }
    })
  },
  render: () => (
    <ForkBrowserTabAskSetting settings={getDefaultSettings('/home')} updateSettings={() => {}} />
  )
})
