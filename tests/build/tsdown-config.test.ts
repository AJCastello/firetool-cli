import { describe, it, expect } from 'bun:test'
import config from '../../tsdown.config.ts'

/**
 * Contract of the build configuration: it must produce the two distributable
 * artifacts at the exact paths the package promises — `dist/cli/index.js`
 * (referenced by `bin`) and `dist/mcp/index.js` (the MCP server artifact) —
 * and the shebang banner must apply to the CLI artifact only.
 *
 * A naive `outDir` change would silently move the CLI artifact away from the
 * declared `bin` path or stamp the shebang onto the MCP artifact; these tests
 * fail on that drift.
 */

type Config = {
  entry?: Record<string, string> | string
  outDir?: string
  banner?: unknown
}

const cfg = config as Config

function entryMap(): Record<string, string> {
  expect(typeof cfg.entry).not.toBe('string')
  return cfg.entry as Record<string, string>
}

describe('tsdown config: two artifacts, stable paths', () => {
  it('maps entry keys that keep dist/cli/index.js as the CLI artifact', () => {
    const entry = entryMap()
    expect(entry['cli/index']).toBe('./src/cli/index.ts')
  })

  it('maps entry keys that produce dist/mcp/index.js as the server artifact', () => {
    const entry = entryMap()
    expect(entry['mcp/index']).toBe('./src/mcp/index.ts')
  })

  it('emits into ./dist so the bin path dist/cli/index.js is preserved', () => {
    expect(cfg.outDir).toBe('./dist')
  })

  it('has exactly the two entries', () => {
    expect(Object.keys(entryMap()).sort()).toEqual(['cli/index', 'mcp/index'])
  })
})

describe('tsdown config: shebang banner applies to the CLI artifact only', () => {
  function bannerFor(fileName: string): string | undefined {
    const banner = cfg.banner as
      | ((ctx: { format: string; fileName: string }) => string | undefined)
      | undefined
    expect(typeof banner).toBe('function')
    const result = banner!({ format: 'esm', fileName })
    return typeof result === 'string' ? result : undefined
  }

  it('stamps the shebang on cli/index.js', () => {
    expect(bannerFor('cli/index.js')).toBe('#!/usr/bin/env node')
  })

  it('stamps nothing on mcp/index.js', () => {
    expect(bannerFor('mcp/index.js')).toBeUndefined()
  })
})
