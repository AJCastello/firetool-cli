import { createRequire } from 'node:module'

/**
 * Read the version from package.json rather than hardcoding it — the same
 * mechanism that feeds `--version` (see src/cli/index.ts).
 *
 * Both the source entrypoint (`src/mcp/`) and the bundled one (`dist/mcp/`)
 * sit two levels below package.json, so the same relative path resolves in
 * either context. Drift between the version announced by the server and the
 * package version is guarded by the RNF-05 test on the `initialize` response.
 */
const require = createRequire(import.meta.url)
const { version } = require('../../package.json') as { version: string }

export function readPackageVersion(): string {
  return version
}
