// A stand-in Claude Code CLI for mcp-down.test.ts (BAD-1877). Its root init frame lists the MCP
// servers in MCP_FAKE_SERVERS (a JSON file the test rewrites), as Claude Code's own init does, and
// it answers the mcp_status control request from the same file, as the /mcp panel reads it.
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const say = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`)
const servers = () => JSON.parse(readFileSync(process.env.MCP_FAKE_SERVERS, 'utf8'))
const sessionId =
  process.argv
    .find((arg) => arg.startsWith('--session-id=') || arg.startsWith('--resume='))
    ?.split('=')[1] ?? 'fake-session'

createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)
  if (frame.type !== 'control_request') {
    return
  }
  const subtype = frame.request.subtype
  say({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: frame.request_id,
      response:
        subtype === 'get_settings'
          ? { model: 'claude-sonnet-5', permissionMode: 'default' }
          : subtype === 'mcp_status'
            ? { mcpServers: servers() }
            : { commands: [], models: [], capabilities: ['msg_lifecycle_v1'] }
    }
  })
  if (subtype === 'initialize') {
    say({
      type: 'system',
      subtype: 'init',
      session_id: sessionId,
      uuid: 'init',
      model: 'claude-sonnet-5',
      mcp_servers: servers()
    })
  }
})
