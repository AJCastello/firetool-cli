import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The `firetool mcp` subcommand: it must start the MCP server over stdio via
 * a dynamic import of the server entrypoint, print nothing on stdout outside
 * the JSON-RPC framing, never call process.exit, and keep serving until the
 * parent closes stdin. It must also appear on the self-describing surface
 * `firetool --help`.
 */

const ROOT = resolve(import.meta.dir, '../..')
const CLI_ENTRY = resolve(ROOT, 'src/cli/index.ts')
const MCP_DOWN_PROJECT = resolve(ROOT, 'tests/fixtures/mcp-down-project')

const TEST_TIMEOUT_MS = 30_000

type JsonRpcMessage = {
  jsonrpc?: string
  id?: number | string
  method?: string
  result?: unknown
  error?: unknown
}

function scrubbedEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (/EMULATOR_HOST|EMULATOR_PORT/.test(key)) continue
    env[key] = value
  }
  return env
}

class CliMcpChild {
  readonly proc
  readonly stdoutLines: string[] = []
  private readonly pending = new Map<number, (msg: JsonRpcMessage) => void>()
  private nextId = 1
  private buffer = ''

  constructor(cwd: string) {
    this.proc = Bun.spawn([process.execPath, CLI_ENTRY, 'mcp'], {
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
      return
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

function packageJsonVersion(): string {
  const raw = readFileSync(resolve(ROOT, 'package.json'), 'utf-8')
  return (JSON.parse(raw) as { version: string }).version
}

describe('firetool --help advertises the mcp command', () => {
  it(
    'lists mcp alongside the other top-level commands',
    async () => {
      const proc = Bun.spawn([process.execPath, CLI_ENTRY, '--help'], {
        cwd: MCP_DOWN_PROJECT,
        stdout: 'pipe',
        stderr: 'pipe',
        env: scrubbedEnv(),
      })
      const [exitCode, text] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
      ])
      expect(exitCode).toBe(0)
      expect(text).toContain('mcp')
    },
    TEST_TIMEOUT_MS,
  )
})

describe('firetool mcp starts the server over stdio (child process)', () => {
  it(
    'completes initialize and tools/list with the package identity, inheriting the working directory',
    async () => {
      const child = new CliMcpChild(MCP_DOWN_PROJECT)
      const init = await child.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'firetool-test', version: '0.0.0' },
      })
      child.notify('initialized')
      expect(init.error).toBeUndefined()
      const serverInfo = (init.result as { serverInfo: { name: string; version: string } })
        .serverInfo
      expect(serverInfo.name).toBe('firetool')
      expect(serverInfo.version).toBe(packageJsonVersion())

      const list = await child.request('tools/list', {})
      expect(list.error).toBeUndefined()
      const tools = (list.result as { tools: unknown[] }).tools
      expect(tools).toHaveLength(8)

      // Nothing but JSON-RPC framing was written to stdout.
      for (const line of child.stdoutLines) {
        expect((JSON.parse(line) as JsonRpcMessage).jsonrpc).toBe('2.0')
      }

      expect(await child.close()).toBe(0)
    },
    TEST_TIMEOUT_MS,
  )
})

describe('structural guard: the mcp subcommand uses a dynamic import', () => {
  it('keeps the SDK dependency tree out of the CLI module graph', () => {
    const source = readFileSync(CLI_ENTRY, 'utf-8')
    // The registration must load the server artifact lazily: a static import
    // would pull @modelcontextprotocol/sdk into every CLI invocation.
    expect(source).toMatch(/import\(\s*['"]\.\.\/mcp\/index\.ts['"]\s*\)/)
  })
})
