// BAD-1659: child of verify-built-modules-load.mjs. Requires each file named on stdin once, as
// the CLI's CommonJS output loads them, and prints one JSON line per file that throws while loading.
// A module that calls process.exit while loading is reported as a failure naming it, instead of
// ending this loader with no list.
'use strict'
const files = require('node:fs').readFileSync(0, 'utf8').split('\n').filter(Boolean)
const failures = []
const realExit = process.exit
class ExitOnLoad extends Error {}
process.exit = (code) => {
  throw new ExitOnLoad(`calls process.exit(${code ?? ''}) while loading`)
}
for (const file of files) {
  try {
    require(file)
  } catch (error) {
    const message = String(error?.message ?? error).split('\n')[0]
    const name = error instanceof ExitOnLoad ? 'ExitOnLoad' : (error?.name ?? 'Error')
    failures.push({ file, name, message })
  }
}
process.exit = realExit
process.stdout.write(`${JSON.stringify(failures)}\n`, () => process.exit(0))
