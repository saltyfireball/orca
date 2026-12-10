// BAD-1672: child of verify-built-modules-load.mjs. Runs one built process or worker entry as its
// program starts (argv[2] the result file, argv[3] the entry, the rest its arguments): requires it
// once, outside a worker and with no parent, and writes to the result file one JSON line saying how
// that synchronous load ended. Work the entry schedules for later never runs: this process exits as
// soon as the require returns.
'use strict'
const { writeFileSync } = require('node:fs')
const [resultFile, file, ...args] = process.argv.slice(2)
process.argv = [process.argv[0], file, ...args]
const realExit = process.exit
class ExitOnLoad extends Error {}
process.exit = (code) => {
  throw new ExitOnLoad(`exit ${code ?? 0}`)
}
let result
try {
  require(file)
  result = { outcome: 'loaded' }
} catch (error) {
  if (error instanceof ExitOnLoad) {
    result = { outcome: 'exited', message: error.message }
  } else {
    const stack = String(error?.stack ?? '')
    // The first stack frame: whether the entry's own code threw (its guard) or a module it imports.
    const frame = stack.split('\n').find((line) => /^\s+at /.test(line)) ?? ''
    result = {
      outcome: 'threw',
      name: error?.name ?? 'Error',
      code: error?.code ?? null,
      message: String(error?.message ?? error).split('\n')[0],
      ownFrame: frame.includes(file)
    }
  }
}
writeFileSync(resultFile, `${JSON.stringify(result)}\n`)
realExit(0)
