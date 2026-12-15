import { describe, it, expect } from 'bun:test'
import { SERVICE_ACTIONS, SERVICE_DESTRUCTIVE_ACTIONS } from '../../src/shared/actions.ts'
import { SERVICE_CATALOG } from '../../src/help/catalog.ts'
import { buildToolCatalog, buildToolsListPayload } from '../../src/mcp/catalog.ts'
import type { TMcpCatalogSources, TMcpToolDefinition, TMcpToolName } from '../../src/mcp/types.ts'
import type { TServiceName } from '../../src/shared/types.ts'

const ALL_SERVICES: TServiceName[] = [
  'auth',
  'firestore',
  'rtdb',
  'storage',
  'functions',
  'pubsub',
  'rules',
]

const EXPECTED_TOOL_NAMES: TMcpToolName[] = [
  'firetool_auth',
  'firetool_firestore',
  'firetool_rtdb',
  'firetool_storage',
  'firetool_functions',
  'firetool_pubsub',
  'firetool_rules',
  'firetool_doctor',
]

function testSources(): TMcpCatalogSources {
  return {
    serviceActions: SERVICE_ACTIONS,
    serviceDescriptions: Object.fromEntries(
      ALL_SERVICES.map((service) => [service, SERVICE_CATALOG[service].description]),
    ) as Record<TServiceName, string>,
    destructiveActions: SERVICE_DESTRUCTIVE_ACTIONS,
  }
}

/**
 * The parity check that guards the announced `action` enum and description
 * (RNF-05, first surface). Returns one message per detected divergence, so
 * it is empty exactly when the announced surface matches the source.
 */
function actionParityViolations(
  catalog: TMcpToolDefinition[],
  actual: Record<TServiceName, readonly string[]>,
): string[] {
  const violations: string[] = []
  for (const service of ALL_SERVICES) {
    const tool = catalog.find((t) => t.name === `firetool_${service}`)
    if (!tool) {
      violations.push(`${service}: firetool_${service} missing from catalog`)
      continue
    }
    const actionProperty = tool.inputSchema.properties['action'] as { enum?: string[] }
    const announced = actionProperty.enum ?? []
    const expected = actual[service]
    if (announced.length !== expected.length || !expected.every((a, i) => announced[i] === a)) {
      violations.push(
        `${service}: announced enum [${announced.join(', ')}] != SERVICE_ACTIONS [${expected.join(', ')}]`,
      )
    }
    for (const action of expected) {
      if (!tool.description.includes(action)) {
        violations.push(`${service}: description does not mention action "${action}"`)
      }
    }
  }
  return violations
}

/** Extract the destructive action list the description announces, or null when absent. */
function parseAnnouncedDestructive(description: string): string[] | null {
  const match = /Destructive actions:\s*([^.]+)\./.exec(description)
  return match ? match[1]!.split(',').map((entry) => entry.trim()) : null
}

/**
 * The parity check that guards the announced destructive list (RNF-05, second
 * surface). Compares, per service, what the description declares against the
 * shared destructive map, and requires the force confirmation to be declared.
 */
function destructiveParityViolations(
  catalog: TMcpToolDefinition[],
  map: Record<TServiceName, readonly string[]>,
): string[] {
  const violations: string[] = []
  for (const service of ALL_SERVICES) {
    const tool = catalog.find((t) => t.name === `firetool_${service}`)
    if (!tool) {
      violations.push(`${service}: firetool_${service} missing from catalog`)
      continue
    }
    const announced = parseAnnouncedDestructive(tool.description) ?? []
    const expected = map[service]
    if (announced.length !== expected.length || !expected.every((a, i) => announced[i] === a)) {
      violations.push(
        `${service}: announced destructive [${announced.join(', ')}] != map [${expected.join(', ')}]`,
      )
    }
    if (expected.length > 0 && !tool.description.includes('force')) {
      violations.push(`${service}: destructive tool does not declare the force confirmation`)
    }
  }
  return violations
}

describe('MCP tool catalog shape', () => {
  const catalog = buildToolCatalog()

  it('produces exactly the 8 expected tool definitions', () => {
    expect(catalog.map((tool) => tool.name).sort()).toEqual([...EXPECTED_TOOL_NAMES].sort())
    expect(catalog).toHaveLength(8)
  })

  it('derives every service action enum from SERVICE_ACTIONS with no hand-written list', () => {
    for (const service of ALL_SERVICES) {
      const tool = catalog.find((t) => t.name === `firetool_${service}`)!
      const actionProperty = tool.inputSchema.properties['action'] as { enum?: string[] }
      expect(actionProperty.enum).toEqual([...SERVICE_ACTIONS[service]])
    }
  })

  it('mentions every implemented action in each service tool description', () => {
    for (const service of ALL_SERVICES) {
      const tool = catalog.find((t) => t.name === `firetool_${service}`)!
      for (const action of SERVICE_ACTIONS[service]) {
        expect(tool.description).toContain(action)
      }
    }
  })

  it('declares destructive actions and the force confirmation in descriptions of destructive services', () => {
    for (const service of ALL_SERVICES) {
      const tool = catalog.find((t) => t.name === `firetool_${service}`)!
      const destructive = SERVICE_DESTRUCTIVE_ACTIONS[service]
      if (destructive.length === 0) continue
      expect(tool.description).toContain(`Destructive actions: ${destructive.join(', ')}.`)
      expect(tool.description).toContain('force')
    }
  })

  it('accepts an optional projectId on every service tool', () => {
    for (const service of ALL_SERVICES) {
      const tool = catalog.find((t) => t.name === `firetool_${service}`)!
      expect(tool.inputSchema.properties['projectId']).toBeDefined()
      expect(tool.inputSchema.required).not.toContain('projectId')
      expect(tool.inputSchema.required).toContain('action')
    }
  })

  it('closes every inputSchema with additionalProperties: false', () => {
    for (const tool of catalog) {
      expect(tool.inputSchema.type).toBe('object')
      expect(tool.inputSchema.additionalProperties).toBe(false)
    }
  })

  it('gives firetool_doctor no required parameter', () => {
    const doctor = catalog.find((t) => t.name === 'firetool_doctor')!
    expect(doctor.inputSchema.required ?? []).toEqual([])
    expect(doctor.inputSchema.properties).toEqual({})
  })
})

describe('action parity with SERVICE_ACTIONS (RNF-05, first surface)', () => {
  it('has zero violations on the real sources', () => {
    expect(actionParityViolations(buildToolCatalog(), SERVICE_ACTIONS)).toEqual([])
  })

  it('fails when a synthetic action is added to SERVICE_ACTIONS', () => {
    const sources = testSources()
    sources.serviceActions = {
      ...SERVICE_ACTIONS,
      firestore: [...SERVICE_ACTIONS.firestore, 'synthesize'],
    }
    expect(actionParityViolations(buildToolCatalog(sources), SERVICE_ACTIONS)).not.toEqual([])
  })

  it('fails when a synthetic action is removed from SERVICE_ACTIONS', () => {
    const sources = testSources()
    sources.serviceActions = {
      ...SERVICE_ACTIONS,
      firestore: SERVICE_ACTIONS.firestore.filter((a) => a !== 'export'),
    }
    expect(actionParityViolations(buildToolCatalog(sources), SERVICE_ACTIONS)).not.toEqual([])
  })

  it('fails when a synthetic action is renamed in SERVICE_ACTIONS', () => {
    const sources = testSources()
    sources.serviceActions = {
      ...SERVICE_ACTIONS,
      firestore: SERVICE_ACTIONS.firestore.map((a) => (a === 'export' ? 'export-renamed' : a)),
    }
    expect(actionParityViolations(buildToolCatalog(sources), SERVICE_ACTIONS)).not.toEqual([])
  })
})

describe('destructive map parity with SERVICE_DESTRUCTIVE_ACTIONS (RNF-05, second surface)', () => {
  it('has zero violations on the real sources', () => {
    expect(destructiveParityViolations(buildToolCatalog(), SERVICE_DESTRUCTIVE_ACTIONS)).toEqual([])
  })

  it('fails when a synthetic destructive action is added to the shared map', () => {
    const sources = testSources()
    sources.destructiveActions = {
      ...SERVICE_DESTRUCTIVE_ACTIONS,
      storage: [...SERVICE_DESTRUCTIVE_ACTIONS.storage, 'upload'],
    }
    expect(
      destructiveParityViolations(buildToolCatalog(sources), SERVICE_DESTRUCTIVE_ACTIONS),
    ).not.toEqual([])
  })

  it('fails when a synthetic destructive action is removed from the shared map', () => {
    const sources = testSources()
    sources.destructiveActions = {
      ...SERVICE_DESTRUCTIVE_ACTIONS,
      storage: SERVICE_DESTRUCTIVE_ACTIONS.storage.filter((a) => a !== 'remove'),
    }
    expect(
      destructiveParityViolations(buildToolCatalog(sources), SERVICE_DESTRUCTIVE_ACTIONS),
    ).not.toEqual([])
  })

  it('fails when a synthetic destructive action is renamed in the shared map', () => {
    const sources = testSources()
    sources.destructiveActions = {
      ...SERVICE_DESTRUCTIVE_ACTIONS,
      storage: SERVICE_DESTRUCTIVE_ACTIONS.storage.map((a) => (a === 'remove' ? 'purge' : a)),
    }
    expect(
      destructiveParityViolations(buildToolCatalog(sources), SERVICE_DESTRUCTIVE_ACTIONS),
    ).not.toEqual([])
  })
})

describe('tools/list token budget (RNF-01)', () => {
  // Measurement rule, declared here so the budget cannot be reinterpreted later:
  // serialize the exact `tools/list` response payload to JSON, count its UTF-8
  // bytes, and measure tokens as ceil(bytes / 4). The announced surface must
  // fit in at most 2000 tokens.
  const MAX_TOKENS = 2000

  it('keeps the serialized tools/list payload within the token budget', () => {
    const json = JSON.stringify(buildToolsListPayload())
    const bytes = Buffer.byteLength(json, 'utf8')
    const measured = Math.ceil(bytes / 4)
    if (measured > MAX_TOKENS) {
      throw new Error(
        `tools/list payload measured ${measured} tokens (ceil(${bytes} bytes / 4)), exceeding the ${MAX_TOKENS} token budget`,
      )
    }
    expect(measured).toBeLessThanOrEqual(MAX_TOKENS)
  })
})
