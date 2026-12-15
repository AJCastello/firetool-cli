import { describe, it, expect } from 'bun:test'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '../..')
const CI_WORKFLOW = resolve(ROOT, '.github/workflows/ci.yml')
const HANDSHAKE_SCRIPT = resolve(ROOT, 'scripts/mcp-handshake.mjs')

/**
 * Drift guards for the CI surfaces this repository promises:
 * - the packaged content must contain both distributable entrypoints
 *   (RNF-07: the server artifact must reach the published package);
 * - the declared Node floor job must exercise the MCP entrypoint with a
 *   minimal stdin handshake (RNF-04: loading the bundle under the floor
 *   proves the SDK dependency tree resolves there).
 *
 * These promises live in YAML that nothing executes locally, so a deleted
 * step is invisible until a user installs a broken package. The tests below
 * fail on that drift instead.
 */
describe('CI workflow drift guards', () => {
  const workflow = readFileSync(CI_WORKFLOW, 'utf-8')

  it('asserts the packaged tarball contains dist/mcp/index.js', () => {
    const packStep = workflow.split('- name: ').find((step) => step.startsWith('Inspect published package'))
    expect(packStep).toBeDefined()
    expect(packStep).toContain('dist/mcp/index.js')
  })

  it('captures the tarball report from stderr, where npm actually prints it', () => {
    const packStep = workflow.split('- name: ').find((step) => step.startsWith('Inspect published package'))
    expect(packStep).toContain('npm pack --dry-run 2>&1')
  })

  it('asserts the packaged tarball still contains the CLI bin artifact', () => {
    const packStep = workflow.split('- name: ').find((step) => step.startsWith('Inspect published package'))
    expect(packStep).toContain('dist/cli/index.js')
  })

  it('exercises the MCP entrypoint under the declared Node floor', () => {
    const floorStep = workflow
      .split('- name: ')
      .find((step) => step.startsWith('Exercise the built'))
    expect(floorStep).toBeDefined()
    expect(floorStep).toContain('scripts/mcp-handshake.mjs')
  })

  it('runs the handshake after switching to the declared minimum Node', () => {
    const steps = workflow.split('- name: ')
    const switchIndex = steps.findIndex((step) => step.startsWith('Switch to the declared minimum'))
    const floorIndex = steps.findIndex((step) => step.startsWith('Exercise the built'))
    expect(switchIndex).toBeGreaterThan(-1)
    expect(floorIndex).toBeGreaterThan(switchIndex)
  })
})

describe('MCP handshake script (plain Node, no runtime dependencies)', () => {
  it('exists as a file', () => {
    expect(existsSync(HANDSHAKE_SCRIPT)).toBe(true)
    expect(statSync(HANDSHAKE_SCRIPT).isFile()).toBe(true)
  })

  it('is syntactically valid under plain Node, not just Bun', () => {
    const result = Bun.spawnSync(['node', '--check', HANDSHAKE_SCRIPT])
    expect(result.exitCode).toBe(0)
  })

  it('declares no import beyond the Node builtins it needs', () => {
    const source = readFileSync(HANDSHAKE_SCRIPT, 'utf-8')
    const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1])
    for (const specifier of imports) {
      expect(specifier!.startsWith('node:')).toBe(true)
    }
  })
})
