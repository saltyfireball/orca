// BAD-1132: reading a connection's peer (BAD-1761) must leave the connection working. The perl that
// asks the kernel is given the socket, and Node pauses a socket it hands to a child, so the host no
// longer saw the orca CLI hang up: the CLI, which waits for the close, stayed for the idle timeout
// after its answer, and a killed `--wait` kept its place.
import { mkdtempSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { UnixSocketTransport } from '../../runtime/rpc/transports/unix-socket-transport'

it.runIf(process.platform === 'linux' || process.platform === 'darwin').each([false, true])(
  'sees the client hang up after the answer (peer read: %s)',
  async (readsPeer) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-peer-close-'))
    const transport = new UnixSocketTransport({ endpoint: join(dir, 's'), kind: 'unix' })
    transport.onMessage(async (_message, reply, context) => {
      // As a real call does, after the socket went idle: inside its data event Node reads on by itself.
      await new Promise((resolve) => setImmediate(resolve))
      reply(String(readsPeer ? await context?.forkSocketPeerPid?.() : 'none'))
    })
    await transport.start()
    try {
      const closed = await new Promise<string>((resolve) => {
        const client = connect(join(dir, 's'), () => client.write('{}\n'))
        let answer = ''
        client.setEncoding('utf8').on('data', (chunk: string) => {
          answer += chunk
          client.end()
        })
        client.once('close', () => resolve(answer.trim()))
      })
      expect(closed).toBe(readsPeer ? String(process.pid) : 'none')
    } finally {
      await transport.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  },
  // Without the resume the close comes only with the 30 s idle timeout.
  5_000
)
