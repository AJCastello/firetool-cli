import { SERVICE_ACTIONS, SERVICE_DESTRUCTIVE_ACTIONS } from '../shared/actions.ts'
import { SERVICE_CATALOG } from '../help/catalog.ts'
import type { TServiceName } from '../shared/types.ts'
import type {
  TMcpCatalogSources,
  TMcpInputSchema,
  TMcpToolDefinition,
  TMcpToolsListPayload,
} from './types.ts'

/**
 * MCP tool catalog, derived — never hand-written.
 *
 * Every service tool is assembled from three shared sources of truth:
 * - `SERVICE_ACTIONS` supplies the `enum` of the `action` parameter;
 * - `SERVICE_CATALOG` supplies the description text that enumerates the
 *   operations each service accepts;
 * - `SERVICE_DESTRUCTIVE_ACTIONS` supplies which actions are destructive,
 *   announced in the description together with the meaning of `force`.
 *
 * No list of operations (or of destructive actions) is rewritten by hand in
 * this module: tests assert parity against the sources and fail on drift.
 */

export const SERVICE_ORDER: readonly TServiceName[] = [
  'auth',
  'firestore',
  'rtdb',
  'storage',
  'functions',
  'pubsub',
  'rules',
]

const DOCTOR_TOOL_NAME = 'firetool_doctor' as const

const DOCTOR_DESCRIPTION =
  'Diagnose the local Firebase emulator context: reports, per service, whether it is configured, running, and where the configuration came from. Call this before any operation.'

/** Marker the destructive-parity test parses the announced destructive list from. */
const DESTRUCTIVE_MARKER = 'Destructive actions:'

const ACTION_PROPERTY_DESCRIPTION = 'Operation to execute.'
const PROJECT_ID_PROPERTY_DESCRIPTION =
  'Explicit project id; needed when .firebaserc declares multiple aliases.'

type TPropertyDefinition = Record<string, unknown> & { type?: string }

/** Extra parameters each service tool accepts, mirroring the tRPC input schemas. */
const SERVICE_EXTRA_PROPERTIES: Record<TServiceName, Record<string, TPropertyDefinition>> = {
  auth: {
    uid: { type: 'string', description: 'User id, for user-scoped operations.' },
    data: { description: 'JSON payload for create-user / update-user.' },
    force: { type: 'boolean', description: 'Confirms an irreversible destructive operation.' },
  },
  firestore: {
    path: { type: 'string', description: 'Document or collection path.' },
    data: { description: 'JSON payload for write operations.' },
    dryRun: { type: 'boolean', description: 'Preview the operation without mutating state.' },
    force: { type: 'boolean', description: 'Confirms an irreversible destructive operation.' },
  },
  rtdb: {
    path: { type: 'string', description: 'Database path.' },
    data: { description: 'JSON payload for write operations.' },
    dryRun: { type: 'boolean', description: 'Preview the operation without mutating state.' },
    force: { type: 'boolean', description: 'Confirms an irreversible destructive operation.' },
  },
  storage: {
    path: { type: 'string', description: 'Object path (prefix for list).' },
    bucket: { type: 'string', description: 'Explicit bucket identifier.' },
    filePath: { type: 'string', description: 'Local file path for upload / download.' },
    dryRun: { type: 'boolean', description: 'Preview the operation without mutating state.' },
    force: { type: 'boolean', description: 'Confirms an irreversible destructive operation.' },
  },
  functions: {
    nameOrUrl: { type: 'string', description: 'Function name or full emulator URL.' },
    data: { description: 'JSON payload passed to the function.' },
  },
  pubsub: {
    topic: { type: 'string', description: 'Topic to publish to.' },
    data: { description: 'JSON message payload.' },
    attributes: {
      type: 'object',
      additionalProperties: { type: 'string' },
      description: 'Optional message attributes.',
    },
  },
  rules: {
    service: { type: 'string', enum: ['firestore', 'storage'], description: 'Rules engine to check.' },
    path: { type: 'string', description: 'Resource path to check access for.' },
    intent: { type: 'string', enum: ['read', 'write'], description: 'Access intent to simulate.' },
    bucket: { type: 'string', description: 'Explicit bucket, for storage checks.' },
    auth: { description: 'Optional identity to simulate (e.g. { uid }).' },
  },
}

/** Required parameters beyond `action`, mirroring the tRPC input schemas. */
const SERVICE_EXTRA_REQUIRED: Record<TServiceName, readonly string[]> = {
  auth: [],
  firestore: [],
  rtdb: [],
  storage: [],
  functions: ['nameOrUrl'],
  pubsub: ['topic', 'data'],
  rules: ['service', 'path', 'intent'],
}

function buildServiceInputSchema(
  service: TServiceName,
  sources: TMcpCatalogSources,
): TMcpInputSchema {
  const properties: Record<string, TPropertyDefinition> = {
    action: {
      type: 'string',
      enum: [...sources.serviceActions[service]],
      description: ACTION_PROPERTY_DESCRIPTION,
    },
    projectId: { type: 'string', description: PROJECT_ID_PROPERTY_DESCRIPTION },
    ...SERVICE_EXTRA_PROPERTIES[service],
  }
  const required = ['action', ...SERVICE_EXTRA_REQUIRED[service]]
  return { type: 'object', properties, required, additionalProperties: false }
}

function buildServiceDescription(service: TServiceName, sources: TMcpCatalogSources): string {
  const description = sources.serviceDescriptions[service]
  const destructive = sources.destructiveActions[service]
  if (!destructive || destructive.length === 0) return description
  return `${description} ${DESTRUCTIVE_MARKER} ${destructive.join(', ')}. Pass force: true to confirm these irreversible operations.`
}

function defaultSources(): TMcpCatalogSources {
  return {
    serviceActions: SERVICE_ACTIONS,
    serviceDescriptions: Object.fromEntries(
      SERVICE_ORDER.map((service) => [service, SERVICE_CATALOG[service].description]),
    ) as Record<TServiceName, string>,
    destructiveActions: SERVICE_DESTRUCTIVE_ACTIONS,
  }
}

function buildServiceTool(service: TServiceName, sources: TMcpCatalogSources): TMcpToolDefinition {
  return {
    name: `firetool_${service}` as TMcpToolDefinition['name'],
    description: buildServiceDescription(service, sources),
    inputSchema: buildServiceInputSchema(service, sources),
  }
}

function buildDoctorTool(): TMcpToolDefinition {
  return {
    name: DOCTOR_TOOL_NAME,
    description: DOCTOR_DESCRIPTION,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  }
}

/** Build the 8 tool definitions from `sources` (defaults to the real shared sources). */
export function buildToolCatalog(sources: TMcpCatalogSources = defaultSources()): TMcpToolDefinition[] {
  return [...SERVICE_ORDER.map((service) => buildServiceTool(service, sources)), buildDoctorTool()]
}

/** Build the exact `tools/list` response payload the server serializes to the wire. */
export function buildToolsListPayload(
  sources: TMcpCatalogSources = defaultSources(),
): TMcpToolsListPayload {
  return { tools: buildToolCatalog(sources) }
}
