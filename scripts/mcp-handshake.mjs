#!/usr/bin/env node
/**
 * Minimal MCP stdio handshake, written for CI's `verify-node-floor` job.
 *
 * The job has already switched to the declared minimum Node by the time this
 * runs, so this script must itself be plain Node with zero runtime
 * dependencies: spawning the built server entrypoint under that runtime and
 * completing `initialize` + `tools/list` proves the SDK and its entire
 * dependency tree resolve on the advertised floor.
 *
 * Assertions:
 * - the server answers `initialize` without a JSON-RPC error;
 * - `tools/list` returns exactly the 8 catalog tools, all `firetool_*`;
 * - closing stdin ends the process cleanly (exit code 0, no signal, no kill).
 */

import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const EXPECTED_TOOL_COUNT = 8
const REQUEST_TIMEOUT_MS = 30_000
const EXIT_TIMEOUT_MS = 30_000

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = realpathSync(resolve(scriptDir, '..'))
const entry = process.argv[2] ?? resolve(repoRoot, 'dist/mcp/index.js')

function fail(message) {
  console.error(`mcp-handshake: ${message}`)
  process.exit(1)
}

const child = spawn(process.execPath, [entry], {
  stdio: ['pipe', 'pipe', 'inherit'],
})

let buffer = ''
let nextId = 1
/** @type {Map<number, (msg: object) => void>} */
const pending = new Map()

child.stdout.setEncoding('utf-8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  let newline = buffer.indexOf('\n')
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (line) {
      let message
      try {
        message = JSON.parse(line)
      } catch (error) {
        fail(`stdout carried a non-JSON line: ${line}`)
      }
      if (typeof message.id === 'number' && pending.has(message.id)) {
        const resolveRequest = pending.get(message.id)
        pending.delete(message.id)
        resolveRequest(message)
      }
    }
    newline = buffer.indexOf('\n')
  }
})

child.on('error', (error) => fail(`failed to spawn ${entry}: ${error.message}`))

function request(method, params) {
  return new Promise((resolveRequest, rejectRequest) => {
    const id = nextId++
    const timer = setTimeout(() => {
      pending.delete(id)
      rejectRequest(new Error(`timed out waiting for "${method}" (id ${id})`))
    }, REQUEST_TIMEOUT_MS)
    pending.set(id, (message) => {
      clearTimeout(timer)
      resolveRequest(message)
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
}

function notify(method) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`)
}

function cleanExit() {
  return new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      rejectExit(new Error('server did not exit after stdin close'))
    }, EXIT_TIMEOUT_MS)
    child.on('exit', (code, signal) => {
      clearTimeout(timer)
      resolveExit({ code, signal })
    })
    child.stdin.end()
  })
}

try {
  const init = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'firetool-ci-handshake', version: '0.0.0' },
  })
  if (init.error) fail(`initialize answered with an error: ${JSON.stringify(init.error)}`)
  if (!init.result?.serverInfo?.name) fail('initialize result carries no serverInfo')

  notify('initialized')

  const list = await request('tools/list', {})
  if (list.error) fail(`tools/list answered with an error: ${JSON.stringify(list.error)}`)
  const tools = list.result?.tools
  if (!Array.isArray(tools)) fail('tools/list result carries no tools array')
  if (tools.length !== EXPECTED_TOOL_COUNT) {
    fail(`tools/list returned ${tools.length} tools, expected ${EXPECTED_TOOL_COUNT}`)
  }
  for (const tool of tools) {
    if (typeof tool.name !== 'string' || !tool.name.startsWith('firetool_')) {
      fail(`unexpected tool name in tools/list: ${JSON.stringify(tool.name)}`)
    }
  }
  console.log(
    `tools/list answered with ${tools.length} tools: ${tools.map((t) => t.name).sort().join(', ')}`,
  )

  const { code, signal } = await cleanExit()
  if (signal) fail(`server exited on signal ${signal} after stdin close, not cleanly`)
  if (code !== 0) fail(`server exited with code ${code} after stdin close, expected 0`)
  console.log('server exited cleanly after stdin close')
  console.log('mcp-handshake: ok')
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}
