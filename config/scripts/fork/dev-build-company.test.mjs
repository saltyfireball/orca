// BAD-1950: a dev build takes the maker name from the lane's env, else from the secret store, and
// carries none when neither names one.
import { describe, expect, it } from 'vitest'
import { devCompanyNameEnv } from './dev-build-company.mjs'

describe('dev build maker name (BAD-1950)', () => {
  it('prefers the env, then the secret, else nothing', () => {
    const secret = () => ' Stored Works\n'
    expect(devCompanyNameEnv({ BLACKFISH_COMPANY_NAME: 'Example Works' }, secret)).toEqual({
      BLACKFISH_COMPANY_NAME: 'Example Works'
    })
    expect(devCompanyNameEnv({ BLACKFISH_COMPANY_NAME: ' ' }, secret)).toEqual({
      BLACKFISH_COMPANY_NAME: 'Stored Works'
    })
    expect(devCompanyNameEnv({}, () => null)).toEqual({})
  })
})
