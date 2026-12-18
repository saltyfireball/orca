// BAD-1950, BAD-1953: a dev build carries who makes Blackfish (BLACKFISH_COMPANY_NAME, "by <name>" in
// About and Settings) and the maker's website (BLACKFISH_COMPANY_URL) as fork-sync's release does:
// the lane's env when it names one, else the secret of that name (`secret get`, on hosts that have
// the helper). A name neither gives is left out: no maker line or link.
import { spawnSync } from 'node:child_process'

export const DEV_COMPANY_NAMES = ['BLACKFISH_COMPANY_NAME', 'BLACKFISH_COMPANY_URL']

function readSecret(name) {
  const read = spawnSync('secret', ['get', name], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  })
  return read.status === 0 && !read.error ? read.stdout : null
}

export function devCompanyEnv(env = process.env, read = readSecret) {
  const out = {}
  for (const name of DEV_COMPANY_NAMES) {
    const value = env[name]?.trim() || read(name)?.trim()
    if (value) {
      out[name] = value
    }
  }
  return out
}
