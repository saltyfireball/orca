import { describe, expect, it } from 'vitest'
import type { GoogleDefaultRead } from '../google/google-bot-accounts'
import type { GoogleAccountView } from '../google/google-connect-types'
import { botConnectorServices, formatBotConnectors } from './bot-connectors-view'

const account = (email: string): GoogleAccountView => ({
  email,
  status: 'connected',
  services: [{ service: 'gmail', state: 'ready' }],
  connectedAt: 0
})

function googleRow(
  googleAccounts?: string[],
  hostEmails = ['Me@Work.com', 'me@gmail.com'],
  googleDefault: GoogleDefaultRead = { email: 'me@work.com' }
) {
  const services = botConnectorServices(
    { slack: null, linear: null, github: null, google: true, googleAccounts },
    {
      gh: 'signed-in',
      linear: false,
      google: hostEmails.map(account),
      googleApp: true,
      googleDefault
    }
  )
  return services.find((service) => service.source === 'google')
}
const googleDetail = (googleAccounts?: string[]) => googleRow(googleAccounts)?.detail

describe('orca bot connectors, Google', () => {
  it('lists only the accounts the bot may use, with its own default', () => {
    expect(googleDetail(['me@gmail.com'])).toBe('me@gmail.com (default): Gmail ready')
    // The host's email case doesn't hide which is the default.
    expect(googleDetail()).toBe('Me@Work.com (default): Gmail ready; me@gmail.com: Gmail ready')
  })

  it('says none of its accounts is here, not that nobody is signed in', () => {
    expect(googleRow(['gone@x.com'])?.gap).toContain(
      'None of the Google accounts on this computer is chosen for you'
    )
  })

  it('marks no default when the computer’s is unreadable and several are chosen', () => {
    const detail = googleRow(['me@work.com', 'me@gmail.com'], undefined, {
      unreadable: 'Keychain denied.'
    })?.detail
    expect(detail).toBe('Me@Work.com: Gmail ready; me@gmail.com: Gmail ready')
  })
})

describe('orca bot connectors, Linear from a token command (fork, BAD-1387)', () => {
  const linearRow = (linear: boolean, linearDetail?: string) =>
    botConnectorServices(
      { slack: null, linear: null, github: null, google: false },
      { gh: 'signed-in', linear, ...(linearDetail ? { linearDetail } : {}) }
    ).find((service) => service.source === 'linear')

  it('says what the command connected as', () => {
    const detail = 'Connected via command as Example Helper App (Example Org).'
    expect(linearRow(true, detail)).toMatchObject({ signedIn: true, detail })
    expect(
      formatBotConnectors({
        bot: 'Helper',
        services: [linearRow(true, detail)!],
        workspaces: []
      })
    ).toContain(`\n  ${detail}`)
    expect(linearRow(false, detail)?.detail).toBeUndefined()
  })
})
