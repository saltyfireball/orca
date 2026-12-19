// Fork (BAD-1996): writes the host data the phone checks draw (src/main/fork/phone-compat) to a JSON
// file. Run with tsx from the checked commit: tsx config/scripts/fork/phone-host-data-write.ts OUT
import { writeFileSync } from 'node:fs'
import { phoneHostData } from '../../../src/main/fork/phone-compat/phone-host-data'

const out = process.argv[2]
if (!out) {
  throw new Error('Usage: phone-host-data-write.ts OUT.json')
}
writeFileSync(out, JSON.stringify(phoneHostData()))
