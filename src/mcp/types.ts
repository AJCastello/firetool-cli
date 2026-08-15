import type { TServiceName } from '../shared/types.ts'

/**
 * Contract types for the MCP tool catalog, per the SDS "Modelo de Dados".
 *
 * The catalog is the announcement surface an agent consumes: every tool
 * definition is derived from the shared sources of truth
 * (`SERVICE_ACTIONS`, `SERVICE_CATALOG`, `SERVICE_DESTRUCTIVE_ACTIONS`)
 * so the announced surface cannot drift from what the routers implement.
 */

export type TMcpToolName =
  | 'firetool_doctor'
  | 'firetool_auth'
  | 'firetool_firestore'
  | 'firetool_rtdb'
  | 'firetool_storage'
  | 'firetool_functions'
  | 'firetool_pubsub'
  | 'firetool_rules'

export type TMcpInputSchema = {
  type: 'object'
  properties: Record<string, unknown>
  required?: string[]
  additionalProperties: false
}

export type TMcpToolDefinition = {
  name: TMcpToolName
  description: string
  inputSchema: TMcpInputSchema
}

/**
 * Sources the catalog derives from. Injectable so tests can perturb a
 * synthetic copy and assert the parity checks fail on drift.
 */
export type TMcpCatalogSources = {
  serviceActions: Record<TServiceName, readonly string[]>
  serviceDescriptions: Record<TServiceName, string>
  destructiveActions: Record<TServiceName, readonly string[]>
}

/** Payload of the `tools/list` response, exactly as serialized for the wire. */
export type TMcpToolsListPayload = {
  tools: TMcpToolDefinition[]
}

/** Single text content block of a `tools/call` result. */
export type TMcpTextContent = {
  type: 'text'
  text: string
}

/**
 * Result of a `tools/call`, exactly as serialized for the wire: the
 * `TFiretoolResult` rendered by `renderJson` as text content, with `isError`
 * being the negation of `ok`.
 */
export type TMcpToolResult = {
  content: TMcpTextContent[]
  isError?: boolean
}
