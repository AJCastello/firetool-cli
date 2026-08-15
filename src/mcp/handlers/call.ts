import { buildToolCatalog } from '../catalog.ts'
import type { TMcpToolResult, TMcpToolName } from '../types.ts'

export type TToolHandler = (args: unknown) => Promise<TMcpToolResult>

/** Names the catalog announces — the authority for unknown-vs-unimplemented. */
const ANNOUNCED_TOOL_NAMES = new Set<string>(buildToolCatalog().map((tool) => tool.name))

function errorResult(text: string): TMcpToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

/**
 * Render an unclassified failure as a tool error response.
 *
 * Deliberately carries no catalog error code: codes are classified by the
 * procedures, and fabricating one here would lie about what failed.
 */
export function diagnosticFailure(operation: string, error: unknown): TMcpToolResult {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  return errorResult(`Unclassified failure while handling ${operation}: ${detail}`)
}

/**
 * Dispatch `tools/call` over the registered handlers.
 *
 * No failure condition ends the process: an unclassified exception becomes a
 * tool error response with diagnostic text, and the next call is served over
 * the same session.
 */
export function createCallToolHandler(handlers: Partial<Record<TMcpToolName, TToolHandler>>) {
  return async (name: string, args: unknown): Promise<TMcpToolResult> => {
    try {
      const handler = handlers[name as TMcpToolName]
      if (handler) return await handler(args)
      if (ANNOUNCED_TOOL_NAMES.has(name)) {
        return errorResult(`Tool "${name}" is announced but not available in this build.`)
      }
      return errorResult(`Unknown tool "${name}". Call tools/list for the available tools.`)
    } catch (error) {
      return diagnosticFailure(`tools/call ${name}`, error)
    }
  }
}
