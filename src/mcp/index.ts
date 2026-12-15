import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { buildToolsListPayload } from './catalog.ts'
import { readPackageVersion } from './version.ts'
import { createDoctorHandler } from './handlers/doctor.ts'
import { createCallToolHandler } from './handlers/call.ts'
import { createServiceHandlers } from './dispatch.ts'

/**
 * MCP server entrypoint over stdio.
 *
 * Built on the SDK's low-level request handlers (`Server` +
 * `setRequestHandler`), not the tool-registration sugar, so the announced JSON
 * and the shape of argument errors stay under Firetool's control.
 *
 * This module never imports from `src/cli/`: `process.stdout.write` and
 * `process.exit` live there, and any stray byte on stdout would corrupt the
 * JSON-RPC framing of the whole session. Nothing here writes to stdout except
 * through the SDK transport.
 */

function formatError(error: unknown): string {
  if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`
  return String(error)
}

// Guards: log to stderr and keep serving. No failure condition may end the
// process — the parent owns the session lifetime through stdin.
process.on('uncaughtException', (error) => {
  process.stderr.write(`[firetool-mcp] uncaughtException: ${formatError(error)}\n`)
})

process.on('unhandledRejection', (reason) => {
  process.stderr.write(`[firetool-mcp] unhandledRejection: ${formatError(reason)}\n`)
})

const callTool = createCallToolHandler({
  firetool_doctor: createDoctorHandler(),
  ...createServiceHandlers(),
})

const server = new Server(
  { name: 'firetool', version: readPackageVersion() },
  { capabilities: { tools: {} } },
)

server.setRequestHandler(ListToolsRequestSchema, () => buildToolsListPayload())

server.setRequestHandler(CallToolRequestSchema, async (request) =>
  callTool(request.params.name, request.params.arguments),
)

async function run(): Promise<void> {
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

run().catch((error) => {
  // A failed startup is logged, never printed to stdout and never exits: the
  // parent closes stdin when it gives up, and the process ends cleanly then.
  process.stderr.write(`[firetool-mcp] failed to start: ${formatError(error)}\n`)
})
