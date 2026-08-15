import { defineConfig } from 'tsdown'

export default defineConfig({
  /**
   * Two distributable artifacts:
   * - `dist/cli/index.js` — the CLI, referenced by the package `bin`
   * - `dist/mcp/index.js` — the MCP server, loaded by `firetool mcp` via a
   *   dynamic import so the SDK dependency tree stays out of the module graph
   *   of a normal CLI invocation.
   *
   * Entry keys carry the subdirectory so the naive-outDir-breaks-bin failure
   * mode cannot happen: with `outDir: './dist'`, key `'cli/index'` keeps the
   * artifact exactly at `dist/cli/index.js`.
   */
  entry: {
    'cli/index': './src/cli/index.ts',
    'mcp/index': './src/mcp/index.ts',
  },
  format: 'esm',
  outDir: './dist',
  clean: true,
  platform: 'node',
  outExtensions: () => ({ js: '.js' }),
  banner: ({ fileName }) => {
    const normalized = fileName.replace(/\\/g, '/').replace(/^\.\//, '')
    return normalized === 'cli/index.js' ? '#!/usr/bin/env node' : undefined
  },
})
