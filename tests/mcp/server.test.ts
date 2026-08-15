import { describe, it, expect } from 'bun:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildToolCatalog, buildToolsListPayload } from '../../src/mcp/catalog.ts'
import { createDoctorHandler } from '../../src/mcp/handlers/doctor.ts'
import { createCallToolHandler } from '../../src/mcp/handlers/call.ts'
import { renderJson } from '../../src/render/index.ts'
import { SERVICE_ACTIONS } from '../../src/shared/actions.ts'
import type { TFiretoolResult } from '../../src/shared/types.ts'

const ROOT = resolve(import.meta.dir, '../..')
const MCP_ENTRY = resolve(ROOT, 'src/mcp/index.ts')
const MCP_DOWN_PROJECT = resolve(ROOT, 'tests/fixtures/mcp-down-project')

const CATALOG_CODES =
  /\[(CONTEXT_NOT_FOUND|SERVICE_NOT_CONFIGURED|EMULATOR_NOT_RUNNING|INVALID_INPUT|CONFIRMATION_REQUIRED|RULE_DENIED|AMBIGUOUS_TARGET)\]/

function packageJson(): { version: string } {
  const raw = readFileSync(resolve(ROOT, 'package.json'), 'utf-8')
  return JSON.parse(raw) as { version: string }
}

// ---------------------------------------------------------------------------
// Minimal fake callers for handler-level tests
// ---------------------------------------------------------------------------

function callerReturning(result: TFiretoolResult) {
  return {
    diagnostics: { getContext: async () => result },
  }
}

const HEALTHY_RESULT: TFiretoolResult = {
  ok: true,
  operation: 'diagnostics.getContext',
  result: [],
  warnings: [],
}

const NOT_FOUND_RESULT: TFiretoolResult = {
  ok: false,
  operation: 'diagnostics.getContext',
  warnings: ['Searched for firebase.json upward from "/nowhere" and found none.'],
  error: {
    code: 'CONTEXT_NOT_FOUND',
    message: 'No firebase.json or emulator environment variables found.',
    hint: 'Run "firebase init" or set FIRESTORE_EMULATOR_HOST.',
  },
}

// ---------------------------------------------------------------------------
// Handler-level tests
// ---------------------------------------------------------------------------

describe('firetool_doctor handler', () => {
  it('serializes the TFiretoolResult with renderJson and sets isError to !ok (ok case)', async () => {
    const handler = createDoctorHandler(() => callerReturning(HEALTHY_RESULT))
    const response = await handler({})
    expect(response.isError).toBe(false)
    expect(response.content).toEqual([{ type: 'text', text: renderJson(HEALTHY_RESULT) }])
  })

  it('serializes the TFiretoolResult with renderJson and sets isError to !ok (failure case)', async () => {
    const handler = createDoctorHandler(() => callerReturning(NOT_FOUND_RESULT))
    const response = await handler({})
    expect(response.isError).toBe(true)
    expect(response.content[0]!.text).toBe(renderJson(NOT_FOUND_RESULT))
  })

  it('resolves cwd at call time, not at handler creation', async () => {
    let seenCwd: string | null = null
    const handler = createDoctorHandler((cwd) => {
      seenCwd = cwd
      return callerReturning(HEALTHY_RESULT)
    })
    await handler({})
    expect(seenCwd).not.toBeNull()
  })
})

describe('tools/call handler resilience', () => {
  it('turns an unclassified caller failure into a diagnostic tool error with no fabricated catalog code', async () => {
    let calls = 0
    const handler = createCallToolHandler({
      firetool_doctor: createDoctorHandler(() => {
        calls += 1
        if (calls === 1) throw new Error('boom: caller exploded')
        return callerReturning(HEALTHY_RESULT)
      }),
    })

    const first = await handler('firetool_doctor', {})
    expect(first.isError).toBe(true)
    expect(first.content[0]!.text).toContain('boom: caller exploded')
    expect(first.content[0]!.text).not.toMatch(CATALOG_CODES)

    // The session survives: the very next call is served normally.
    const second = await handler('firetool_doctor', {})
    expect(second.isError).toBe(false)
    expect(second.content[0]!.text).toBe(renderJson(HEALTHY_RESULT))
  })

  it('answers an announced-but-unimplemented service tool with an error result, not a crash', async () => {
    const handler = createCallToolHandler({
      firetool_doctor: createDoctorHandler(() => callerReturning(HEALTHY_RESULT)),
    })
    const response = await handler('firetool_firestore', {})
    expect(response.isError).toBe(true)
    expect(response.content[0]!.text).toContain('firetool_firestore')
  })

  it('answers an unknown tool with an error result, not a crash', async () => {
    const handler = createCallToolHandler({})
    const response = await handler('firetool_nope', {})
    expect(response.isError).toBe(true)
    expect(response.content[0]!.text).toContain('firetool_nope')
  })
})

// ---------------------------------------------------------------------------
// Structural guard: the MCP layer never imports src/cli/ (stdout/exit live there)
// ---------------------------------------------------------------------------

describe('structural guard: no src/cli/ imports in src/mcp', () => {
  function listTsFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) return listTsFiles(full)
      return full.endsWith('.ts') ? [full] : []
    })
  }

  it('contains no import from the CLI layer', () => {
    for (const file of listTsFiles(resolve(ROOT, 'src/mcp'))) {
      const source = readFileSync(file, 'utf-8')
      expect(source).not.toMatch(/from\s+['"][^'"]*\bcli\//)
    }
  })
})

// ---------------------------------------------------------------------------
// RNF-05, third surface: announced version must match package.json
// ---------------------------------------------------------------------------

/**
 * The drift check guarding the version announced in `initialize` (RNF-05,
 * third surface). Returns one message per detected divergence, so it is
 * empty exactly when the announced identity matches the package.
 */
function versionDriftViolations(
  announced: { name: string; version: string },
  pkg: { version: string },
): string[] {
  const violations: string[] = []
  if (announced.name !== 'firetool') {
    violations.push(`announced server name "${announced.name}" != "firetool"`)
  }
  if (announced.version !== pkg.version) {
    violations.push(`announced version ${announced.version} != package.json ${pkg.version}`)
  }
  return violations
}

describe('announced version parity with package.json (RNF-05, third surface)', () => {
  it('detects a forged divergent version', () => {
    const forged = { name: 'firetool', version: '999.999.999' }
    expect(versionDriftViolations(forged, packageJson())).not.toEqual([])
  })

  it('detects a forged server name', () => {
    const forged = { name: 'not-firetool', version: packageJson().version }
    expect(versionDriftViolations(forged, packageJson())).not.toEqual([])
  })

  it('has zero violations for a faithful announcement', () => {
    expect(versionDriftViolations({ name: 'firetool', version: packageJson().version }, packageJson())).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Child-process tests: the server speaking real JSON-RPC frames over stdio
// ---------------------------------------------------------------------------

type JsonRpcMessage = {
  jsonrpc?: string
  id?: number | string
  method?: string
  result?: unknown
  error?: unknown
}

const TEST_TIMEOUT_MS = 30_000

/** Environment without emulator variables, so discovery sees only the fixtures. */
function scrubbedEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (/EMULATOR_HOST|EMULATOR_PORT/.test(key)) continue
    env[key] = value
  }
  return env
}

class McpChild {
  readonly proc
  readonly stdoutLines: string[] = []
  private readonly pending = new Map<number, (msg: JsonRpcMessage) => void>()
  private nextId = 1
  private buffer = ''

  constructor(cwd: string) {
    this.proc = Bun.spawn([process.execPath, MCP_ENTRY], {
      cwd,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      env: scrubbedEnv(),
    })
    void this.pumpStdout()
    void new Response(this.proc.stderr).text()
  }

  private async pumpStdout(): Promise<void> {
    const decoder = new TextDecoder()
    for await (const chunk of this.proc.stdout as ReadableStream<Uint8Array>) {
      this.buffer += decoder.decode(chunk, { stream: true })
      let newline = this.buffer.indexOf('\n')
      while (newline >= 0) {
        const line = this.buffer.slice(0, newline).trim()
        this.buffer = this.buffer.slice(newline + 1)
        if (line) {
          this.stdoutLines.push(line)
          this.dispatch(line)
        }
        newline = this.buffer.indexOf('\n')
      }
    }
  }

  private dispatch(line: string): void {
    let message: JsonRpcMessage
    try {
      message = JSON.parse(line) as JsonRpcMessage
    } catch {
      return // the framing assertions inspect stdoutLines directly
    }
    if (typeof message.id === 'number') {
      const waiter = this.pending.get(message.id)
      if (waiter) {
        this.pending.delete(message.id)
        waiter(message)
      }
    }
  }

  request(method: string, params: unknown): Promise<JsonRpcMessage> {
    const id = this.nextId++
    const response = new Promise<JsonRpcMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`timed out waiting for "${method}" (id ${id})`))
      }, 15_000)
      this.pending.set(id, (msg) => {
        clearTimeout(timer)
        resolve(msg)
      })
    })
    this.proc.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    return response
  }

  notify(method: string): void {
    this.proc.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`)
  }

  /** Close stdin and wait for a clean exit, killing only on timeout. */
  async close(): Promise<number> {
    this.proc.stdin!.end()
    const exitCode = await Promise.race([
      this.proc.exited,
      new Promise<number>((_, reject) =>
        setTimeout(() => {
          this.proc.kill()
          reject(new Error('server did not exit after stdin close'))
        }, 10_000),
      ),
    ])
    return exitCode
  }
}

async function handshake(child: McpChild, cwd: string): Promise<JsonRpcMessage> {
  void cwd
  const init = await child.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'firetool-test', version: '0.0.0' },
  })
  child.notify('initialized')
  return init
}

function asObject(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>
}

describe('MCP stdio server (child process, real JSON-RPC frames)', () => {
  it(
    'initialize announces name "firetool" and the package.json version, with zero drift',
    async () => {
      const child = new McpChild(MCP_DOWN_PROJECT)
      const init = await handshake(child, MCP_DOWN_PROJECT)
      expect(init.error).toBeUndefined()
      const serverInfo = asObject(asObject(init.result).serverInfo)
      expect(serverInfo.name).toBe('firetool')
      expect(versionDriftViolations(serverInfo as { name: string; version: string }, packageJson())).toEqual([])
      expect(await child.close()).toBe(0)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'tools/list responds with exactly the 8 catalog definitions',
    async () => {
      const child = new McpChild(MCP_DOWN_PROJECT)
      await handshake(child, MCP_DOWN_PROJECT)
      const list = await child.request('tools/list', {})
      expect(list.error).toBeUndefined()
      expect(asObject(list.result).tools).toEqual(buildToolsListPayload().tools)
      expect((asObject(list.result).tools as unknown[]).map((t) => (t as { name: string }).name).sort()).toEqual(
        buildToolCatalog().map((t) => t.name).sort(),
      )
      expect(await child.close()).toBe(0)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'firetool_doctor with declared emulators down returns ok:true and names the start command',
    async () => {
      const child = new McpChild(MCP_DOWN_PROJECT)
      await handshake(child, MCP_DOWN_PROJECT)
      const call = await child.request('tools/call', { name: 'firetool_doctor', arguments: {} })
      expect(call.error).toBeUndefined()
      const toolResult = asObject(call.result)
      expect(toolResult.isError).toBeFalsy()

      const diagnosis = JSON.parse((toolResult.content as { text: string }[])[0]!.text) as TFiretoolResult<
        Array<{ service: string; configured: boolean; running: boolean; host?: string; port?: number; source: string }>
      >
      expect(diagnosis.ok).toBe(true)
      expect(diagnosis.operation).toBe('diagnostics.getContext')
      for (const status of diagnosis.result!) {
        if (status.configured) {
          expect(status.running).toBe(false)
          expect(status.host).toBeDefined()
          expect(status.port).toBeDefined()
        }
        expect(['firebase.json', 'env', 'inferred']).toContain(status.source)
      }
      const auth = diagnosis.result!.find((s) => s.service === 'auth')!
      expect(auth.configured).toBe(true)
      expect(auth.source).toBe('firebase.json')
      expect(auth.port).toBe(45901)
      expect(
        diagnosis.warnings.some((w) => w.includes('firebase emulators:start --only auth,firestore')),
      ).toBe(true)

      // The session stays usable after the diagnosis.
      const next = await child.request('tools/list', {})
      expect(asObject(next.result).tools).toHaveLength(8)
      expect(await child.close()).toBe(0)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'firetool_doctor outside a Firebase project returns CONTEXT_NOT_FOUND and the session continues',
    async () => {
      const noProjectDir = mkdtempSync(join(tmpdir(), 'firetool-mcp-noctx-'))
      try {
        const child = new McpChild(noProjectDir)
        await handshake(child, noProjectDir)
        const call = await child.request('tools/call', { name: 'firetool_doctor', arguments: {} })
        expect(call.error).toBeUndefined()
        const toolResult = asObject(call.result)
        expect(toolResult.isError).toBe(true)

        const diagnosis = JSON.parse(
          (toolResult.content as { text: string }[])[0]!.text,
        ) as TFiretoolResult
        expect(diagnosis.ok).toBe(false)
        expect(diagnosis.error?.code).toBe('CONTEXT_NOT_FOUND')
        expect(diagnosis.error?.hint).toBeTruthy()
        expect(diagnosis.warnings.some((w) => w.includes(noProjectDir))).toBe(true)

        // The next call is served normally over the same session.
        const next = await child.request('tools/call', { name: 'firetool_doctor', arguments: {} })
        expect(next.error).toBeUndefined()
        expect(asObject(next.result).content).toBeDefined()

        // Every byte written on stdout is valid JSON-RPC framing.
        expect(child.stdoutLines.length).toBeGreaterThan(0)
        for (const line of child.stdoutLines) {
          const message = JSON.parse(line) as JsonRpcMessage
          expect(message.jsonrpc).toBe('2.0')
        }

        expect(await child.close()).toBe(0)
      } finally {
        rmSync(noProjectDir, { recursive: true, force: true })
      }
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'closing stdin ends the process cleanly with no leftover process',
    async () => {
      const child = new McpChild(MCP_DOWN_PROJECT)
      await handshake(child, MCP_DOWN_PROJECT)
      // Exit code 0 with no timeout kill is the clean-exit contract; a leftover
      // process would hang the close() race instead and fail the test.
      expect(await child.close()).toBe(0)
    },
    TEST_TIMEOUT_MS,
  )
})

describe('service tools over the real transport (dispatcher wired)', () => {
  it(
    'an action outside the service enum returns INVALID_INPUT with the valid actions in the hint, end to end',
    async () => {
      // Proves the SDK does not intercept the argument before the handler:
      // the response body is a classified TFiretoolResult, not a schema rejection.
      const child = new McpChild(MCP_DOWN_PROJECT)
      await handshake(child, MCP_DOWN_PROJECT)
      const call = await child.request('tools/call', {
        name: 'firetool_firestore',
        arguments: { action: 'push', path: 'products' },
      })
      expect(call.error).toBeUndefined()
      const toolResult = asObject(call.result)
      expect(toolResult.isError).toBe(true)

      const body = JSON.parse((toolResult.content as { text: string }[])[0]!.text) as TFiretoolResult
      expect(body.ok).toBe(false)
      expect(body.operation).toBe('firestore.push')
      expect(body.error?.code).toBe('INVALID_INPUT')
      expect(body.error?.hint).toBe(
        `Valid actions: ${SERVICE_ACTIONS.firestore.join(', ')}.`,
      )
      expect(body.error?.message).toContain('push')

      // The session survives and the next call is served normally.
      const next = await child.request('tools/list', {})
      expect(asObject(next.result).tools).toHaveLength(8)
      expect(await child.close()).toBe(0)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'a service call against a down emulator returns EMULATOR_NOT_RUNNING machine-readably over the transport',
    async () => {
      const child = new McpChild(MCP_DOWN_PROJECT)
      await handshake(child, MCP_DOWN_PROJECT)
      const call = await child.request('tools/call', {
        name: 'firetool_auth',
        arguments: { action: 'list-users' },
      })
      expect(call.error).toBeUndefined()
      const toolResult = asObject(call.result)
      expect(toolResult.isError).toBe(true)

      const body = JSON.parse((toolResult.content as { text: string }[])[0]!.text) as TFiretoolResult
      expect(body.ok).toBe(false)
      expect(body.operation).toBe('auth.list-users')
      expect(body.error?.code).toBe('EMULATOR_NOT_RUNNING')
      expect(body.error?.hint).toContain('firebase emulators:start')

      expect(await child.close()).toBe(0)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'every service tool is wired to the dispatcher (announced implies callable)',
    async () => {
      const child = new McpChild(MCP_DOWN_PROJECT)
      await handshake(child, MCP_DOWN_PROJECT)
      const bogus = await child.request('tools/call', {
        name: 'firetool_pubsub',
        arguments: { action: 'nope', topic: 't', data: {} },
      })
      expect(bogus.error).toBeUndefined()
      const toolResult = asObject(bogus.result)
      expect(toolResult.isError).toBe(true)
      const body = JSON.parse((toolResult.content as { text: string }[])[0]!.text) as TFiretoolResult
      // INVALID_INPUT from the MCP layer — not the "announced but not
      // available in this build" placeholder the unwired tools used to give.
      expect(body.error?.code).toBe('INVALID_INPUT')
      expect(body.error?.hint).toBe(`Valid actions: ${SERVICE_ACTIONS.pubsub.join(', ')}.`)

      expect(await child.close()).toBe(0)
    },
    TEST_TIMEOUT_MS,
  )
})
