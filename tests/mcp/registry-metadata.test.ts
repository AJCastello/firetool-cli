import { describe, it, expect } from 'bun:test'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '../..')
const PACKAGE_JSON = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf-8'))
const SERVER_JSON_PATH = resolve(ROOT, 'server.json')

/**
 * Drift guards for the registry metadata this repository promises:
 * - `mcpName` in package.json must be present and identical to `name` in
 *   server.json, because registry ownership verification rejects divergence;
 * - server.json must follow the official "embedded MCP inside a CLI" shape:
 *   the packages entry points at this same npm package and starts the server
 *   with a positional `mcp` argument, not a separate server-only package;
 * - server.json is repository metadata and must NOT ship inside the npm
 *   tarball;
 * - the single entry skill must present both doors and disclose the
 *   filesystem capability that enabling the MCP server grants.
 *
 * These promises live in static files that nothing executes, so silent drift
 * is invisible until a registry rejects the submission or a human unknowingly
 * grants filesystem access. The tests below fail on that drift instead.
 */

describe('package.json registry metadata', () => {
  it('declares mcpName in GitHub reverse-namespace format', () => {
    const mcpName: unknown = PACKAGE_JSON.mcpName
    expect(typeof mcpName).toBe('string')
    expect(mcpName).toMatch(/^io\.github\.[a-zA-Z0-9-]+\/[a-zA-Z0-9._-]+$/)
  })
})

describe('server.json (embedded MCP inside a CLI)', () => {
  it('exists at the repository root', () => {
    expect(existsSync(SERVER_JSON_PATH)).toBe(true)
  })

  const server = existsSync(SERVER_JSON_PATH)
    ? (JSON.parse(readFileSync(SERVER_JSON_PATH, 'utf-8')) as Record<string, unknown>)
    : {}

  it('pins the exact official server.json schema', () => {
    expect(server.$schema).toBe(
      'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    )
  })

  it('has a name identical to package.json mcpName', () => {
    expect(server.name).toBe(PACKAGE_JSON.mcpName)
  })

  it('satisfies the schema shape for name, description and version', () => {
    expect(server.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/)
    expect((server.description as string).length).toBeGreaterThan(0)
    expect((server.description as string).length).toBeLessThanOrEqual(100)
    expect(server.version).toBe(PACKAGE_JSON.version)
  })

  it('packages this own npm package with stdio transport and the positional mcp argument', () => {
    const packages = server.packages as Array<Record<string, unknown>>
    expect(packages).toHaveLength(1)
    const pkg = packages[0]!
    expect(pkg.registryType).toBe('npm')
    expect(pkg.identifier).toBe(PACKAGE_JSON.name)
    expect((pkg.transport as Record<string, unknown>).type).toBe('stdio')

    const args = pkg.packageArguments as Array<Record<string, unknown>>
    expect(args).toBeDefined()
    const positional = args.find((arg) => arg.type === 'positional')
    expect(positional).toBeDefined()
    expect(positional!.value).toBe('mcp')
  })

  it('is not shipped inside the npm tarball', () => {
    const files = PACKAGE_JSON.files as string[]
    expect(files).not.toContain('server.json')
  })
})

describe('single entry skill', () => {
  const SKILL_DIR = resolve(ROOT, 'skills')
  const SKILL_PATH = resolve(SKILL_DIR, 'firetool-cli/SKILL.md')
  const skill = readFileSync(SKILL_PATH, 'utf-8')

  it('is the only skill shipped by this repository', () => {
    expect(readdirSync(SKILL_DIR)).toEqual(['firetool-cli'])
  })

  it('presents the CLI as the primary door', () => {
    expect(skill).toMatch(/primary/i)
    expect(skill).toContain('firetool --help')
  })

  it('presents the MCP server as the second door via `firetool mcp`', () => {
    expect(skill).toMatch(/second door/i)
    expect(skill).toContain('firetool mcp')
  })

  it('tells the agent what to do when the MCP server is unavailable', () => {
    expect(skill).toMatch(/not available|unavailable/i)
    expect(skill).toMatch(/equivalent CLI|CLI equivalent|same operation/i)
  })

  it('discloses the arbitrary filePath filesystem capability of storage upload and download', () => {
    expect(skill).toContain('storage upload')
    expect(skill).toContain('storage download')
    expect(skill).toMatch(/arbitrary (local )?file ?path/i)
    expect(skill).toMatch(/reads? a file from/i)
    expect(skill).toMatch(/writes? a file to/i)
  })
})
