// BAD-1950, BAD-1953: a dev build takes the maker's name and website from the lane's env, else from
// the secret store, and carries neither when nothing names them.
import { describe, expect, it } from 'vitest'
import { devCompanyEnv } from './dev-build-company.mjs'

describe('dev build maker name and website (BAD-1950, BAD-1953)', () => {
  const stored = {
    BLACKFISH_COMPANY_NAME: ' Stored Works\n',
    BLACKFISH_COMPANY_URL: 'https://stored.example.test\n'
  }
  const secret = (name) => stored[name] ?? null

  it('prefers the env, then the secret, else nothing', () => {
    expect(
      devCompanyEnv(
        { BLACKFISH_COMPANY_NAME: 'Example Works', BLACKFISH_COMPANY_URL: 'https://example.test' },
        secret
      )
    ).toEqual({
      BLACKFISH_COMPANY_NAME: 'Example Works',
      BLACKFISH_COMPANY_URL: 'https://example.test'
    })
    expect(devCompanyEnv({ BLACKFISH_COMPANY_NAME: ' ' }, secret)).toEqual({
      BLACKFISH_COMPANY_NAME: 'Stored Works',
      BLACKFISH_COMPANY_URL: 'https://stored.example.test'
    })
    expect(devCompanyEnv({}, () => null)).toEqual({})
  })

  it('asks the secret store for each name it reads', () => {
    const asked = []
    devCompanyEnv({}, (name) => {
      asked.push(name)
      return null
    })
    expect(asked).toEqual(['BLACKFISH_COMPANY_NAME', 'BLACKFISH_COMPANY_URL'])
  })
})
