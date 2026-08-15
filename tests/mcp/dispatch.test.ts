import { describe, it, expect, beforeAll, afterAll } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  dispatchServiceCall,
  createServiceHandlers,
  type TServiceCaller,
  type TAuthExecuteInput,
  type TServiceExecuteInput,
  type TFunctionsCallInput,
  type TPubSubPublishInput,
  type TRulesCheckInput,
} from '../../src/mcp/dispatch.ts'
import { createCaller } from '../../src/server/caller.ts'
import { renderJson } from '../../src/render/index.ts'
import { net } from '../../src/discovery/net.ts'
import { SERVICE_ACTIONS } from '../../src/shared/actions.ts'
import type { TFiretoolResult, TServiceName } from '../../src/shared/types.ts'

const ROOT = resolve(import.meta.dir, '../..')
const DOWN_PROJECT = resolve(ROOT, 'tests/fixtures/mcp-down-project')
const AMBIGUOUS_PROJECT = resolve(ROOT, 'tests/fixtures/mcp-ambiguous-project')
const REMOTE_PROJECT = resolve(ROOT, 'tests/fixtures/mcp-remote-project')

// ---------------------------------------------------------------------------
// Recording fake caller — captures the exact procedure input per call
// ---------------------------------------------------------------------------

type TRecordedCall = { procedure: string; input: unknown }

function recordingCallerFactory(
  result: TFiretoolResult,
  calls: TRecordedCall[],
  cwds: string[] = [],
): (cwd: string) => TServiceCaller {
  const record = (procedure: string) => async (input: unknown): Promise<TFiretoolResult> => {
    calls.push({ procedure, input })
    return result
  }
  const caller: TServiceCaller = {
    auth: { execute: record('auth.execute') as TServiceCaller['auth']['execute'] },
    firestore: { execute: record('firestore.execute') as TServiceCaller['firestore']['execute'] },
    rtdb: { execute: record('rtdb.execute') as TServiceCaller['rtdb']['execute'] },
    storage: { execute: record('storage.execute') as TServiceCaller['storage']['execute'] },
    functions: { invoke: record('functions.invoke') as TServiceCaller['functions']['invoke'] },
    pubsub: { publish: record('pubsub.publish') as TServiceCaller['pubsub']['publish'] },
    rules: { check: record('rules.check') as TServiceCaller['rules']['check'] },
  }
  return (cwd: string) => {
    cwds.push(cwd)
    return caller
  }
}

const OK_RESULT: TFiretoolResult = {
  ok: true,
  operation: 'fake.operation',
  result: { fake: true },
  warnings: [],
}

/** Dispatch with a recording fake caller and return the single recorded input. */
async function dispatchRecording(
  service: TServiceName,
  args: unknown,
  result: TFiretoolResult = OK_RESULT,
): Promise<{ procedure: string; input: unknown }> {
  const calls: TRecordedCall[] = []
  const factory = recordingCallerFactory(result, calls)
  const returned = await dispatchServiceCall(service, args, factory)
  expect(calls).toHaveLength(1)
  expect(returned).toBe(result)
  return calls[0]!
}

// ---------------------------------------------------------------------------
// Translation parity: the dispatcher must build exactly the input the CLI
// builds for the equivalent command (expected literals from src/cli/*.ts)
// ---------------------------------------------------------------------------

describe('dispatch: argument translation parity with the CLI', () => {
  it('firestore get: path -> target.resourcePath', async () => {
    const { procedure, input } = await dispatchRecording('firestore', {
      action: 'get',
      path: 'products/abc123',
    })
    expect(procedure).toBe('firestore.execute')
    expect(input).toEqual({
      action: 'get',
      target: { service: 'firestore', resourcePath: 'products/abc123' },
    })
  })

  it('firestore seed: data, dryRun and force pass through untouched', async () => {
    const { input } = await dispatchRecording('firestore', {
      action: 'seed',
      path: 'products',
      data: [{ _id: 'p1', name: 'Thing' }],
      dryRun: true,
      force: false,
    })
    expect(input).toEqual({
      action: 'seed',
      target: { service: 'firestore', resourcePath: 'products' },
      data: [{ _id: 'p1', name: 'Thing' }],
      dryRun: true,
      force: false,
    })
  })

  it('firestore clear: no path means no resourcePath on the target, like the CLI', async () => {
    const { input } = await dispatchRecording('firestore', { action: 'clear', force: true })
    expect(input).toEqual({
      action: 'clear',
      target: { service: 'firestore' },
      force: true,
    })
  })

  it('rtdb set: path -> target.resourcePath, data passes through', async () => {
    const { procedure, input } = await dispatchRecording('rtdb', {
      action: 'set',
      path: '/users/alice',
      data: { name: 'Alice' },
    })
    expect(procedure).toBe('rtdb.execute')
    expect(input).toEqual({
      action: 'set',
      target: { service: 'rtdb', resourcePath: '/users/alice' },
      data: { name: 'Alice' },
    })
  })

  it('auth get-user: uid -> target.identifier', async () => {
    const { procedure, input } = await dispatchRecording('auth', {
      action: 'get-user',
      uid: 'some-uid',
    })
    expect(procedure).toBe('auth.execute')
    expect(input).toEqual({
      action: 'get-user',
      target: { service: 'auth', identifier: 'some-uid' },
    })
  })

  it('auth delete-user: uid -> target.identifier, force passes through', async () => {
    const { input } = await dispatchRecording('auth', {
      action: 'delete-user',
      uid: 'uid1',
      force: true,
    })
    expect(input).toEqual({
      action: 'delete-user',
      target: { service: 'auth', identifier: 'uid1' },
      force: true,
    })
  })

  it('auth create-user: data payload passes through', async () => {
    const { input } = await dispatchRecording('auth', {
      action: 'create-user',
      data: { email: 'test@example.com', password: 'password123' },
    })
    expect(input).toEqual({
      action: 'create-user',
      target: { service: 'auth' },
      data: { email: 'test@example.com', password: 'password123' },
    })
  })

  it('storage list: bucket -> target.identifier, prefix travels in target.resourcePath', async () => {
    const { procedure, input } = await dispatchRecording('storage', {
      action: 'list',
      bucket: 'my-bucket',
      path: 'uploads/',
    })
    expect(procedure).toBe('storage.execute')
    expect(input).toEqual({
      action: 'list',
      target: { service: 'storage', identifier: 'my-bucket', resourcePath: 'uploads/' },
    })
  })

  it('storage upload: filePath passes through next to path -> target.resourcePath', async () => {
    const { input } = await dispatchRecording('storage', {
      action: 'upload',
      path: 'remote/object.json',
      bucket: 'my-bucket',
      filePath: './local/object.json',
    })
    expect(input).toEqual({
      action: 'upload',
      target: { service: 'storage', identifier: 'my-bucket', resourcePath: 'remote/object.json' },
      filePath: './local/object.json',
    })
  })

  it('storage download: same filePath parity as upload, no new path restriction', async () => {
    const { input } = await dispatchRecording('storage', {
      action: 'download',
      path: 'remote/object.json',
      filePath: '/tmp/wherever/object.json',
    })
    expect(input).toEqual({
      action: 'download',
      target: { service: 'storage', resourcePath: 'remote/object.json' },
      filePath: '/tmp/wherever/object.json',
    })
  })

  it('storage remove: dryRun and force pass through like the CLI flags', async () => {
    const { input } = await dispatchRecording('storage', {
      action: 'remove',
      path: 'old/object.txt',
      dryRun: true,
    })
    expect(input).toEqual({
      action: 'remove',
      target: { service: 'storage', resourcePath: 'old/object.txt' },
      dryRun: true,
    })
  })

  it('functions call: nameOrUrl and data map to functions.invoke', async () => {
    const { procedure, input } = await dispatchRecording('functions', {
      action: 'call',
      nameOrUrl: 'myFn',
      data: { hello: 'world' },
    })
    expect(procedure).toBe('functions.invoke')
    expect(input).toEqual({ nameOrUrl: 'myFn', data: { hello: 'world' } })
  })

  it('pubsub publish: topic, data and attributes map to pubsub.publish', async () => {
    const { procedure, input } = await dispatchRecording('pubsub', {
      action: 'publish',
      topic: 'events',
      data: { kind: 'test' },
      attributes: { origin: 'mcp' },
    })
    expect(procedure).toBe('pubsub.publish')
    expect(input).toEqual({
      topic: 'events',
      data: { kind: 'test' },
      attributes: { origin: 'mcp' },
    })
  })

  it('rules check: bucket -> target.identifier, path -> target.resourcePath, auth passes through', async () => {
    const { procedure, input } = await dispatchRecording('rules', {
      action: 'check',
      service: 'storage',
      path: 'uploads/file.txt',
      intent: 'read',
      bucket: 'my-bucket',
      auth: { uid: 'user1' },
    })
    expect(procedure).toBe('rules.check')
    expect(input).toEqual({
      service: 'storage',
      target: {
        service: 'storage',
        resourcePath: 'uploads/file.txt',
        identifier: 'my-bucket',
      },
      intent: 'read',
      auth: { uid: 'user1' },
    })
  })

  it('rules check for firestore: service echoes into target, no bucket', async () => {
    const { input } = await dispatchRecording('rules', {
      action: 'check',
      service: 'firestore',
      path: 'products/abc',
      intent: 'write',
      auth: { uid: 'user1', email: 'u@example.com' },
    })
    expect(input).toEqual({
      service: 'firestore',
      target: { service: 'firestore', resourcePath: 'products/abc' },
      intent: 'write',
      auth: { uid: 'user1', email: 'u@example.com' },
    })
  })

  it('projectId maps to target.projectId on every service shape', async () => {
    const { input: authInput } = await dispatchRecording('auth', {
      action: 'list-users',
      projectId: 'demo-first',
    })
    expect(authInput).toEqual({
      action: 'list-users',
      target: { service: 'auth', projectId: 'demo-first' },
    })

    const { input: fsInput } = await dispatchRecording('firestore', {
      action: 'list',
      path: 'products',
      projectId: 'demo-second',
    })
    expect(fsInput).toEqual({
      action: 'list',
      target: { service: 'firestore', resourcePath: 'products', projectId: 'demo-second' },
    })
  })
})

// ---------------------------------------------------------------------------
// Action validation in the MCP layer, before any emulator contact
// ---------------------------------------------------------------------------

describe('dispatch: action validation at the MCP layer', () => {
  const BOGUS: Partial<Record<TServiceName, string>> = {
    auth: 'call',
    firestore: 'push',
    rtdb: 'upload',
    storage: 'get',
    functions: 'publish',
    pubsub: 'call',
    rules: 'get',
  }

  for (const service of Object.keys(SERVICE_ACTIONS) as TServiceName[]) {
    it(`${service}: bogus action returns INVALID_INPUT with the valid actions in the hint, caller never invoked`, async () => {
      const calls: TRecordedCall[] = []
      const factory = recordingCallerFactory(OK_RESULT, calls)
      const result = await dispatchServiceCall(service, { action: BOGUS[service] }, factory)
      expect(result.ok).toBe(false)
      expect(result.operation).toBe(`${service}.${BOGUS[service]}`)
      expect(result.error?.code).toBe('INVALID_INPUT')
      expect(result.error?.hint).toBe(`Valid actions: ${SERVICE_ACTIONS[service].join(', ')}.`)
      expect(calls).toHaveLength(0)
    })
  }

  it('missing action returns INVALID_INPUT naming the service and its valid actions', async () => {
    const calls: TRecordedCall[] = []
    const factory = recordingCallerFactory(OK_RESULT, calls)
    const result = await dispatchServiceCall('firestore', {}, factory)
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('INVALID_INPUT')
    expect(result.error?.hint).toBe(`Valid actions: ${SERVICE_ACTIONS.firestore.join(', ')}.`)
    expect(calls).toHaveLength(0)
  })

  it('non-object arguments return INVALID_INPUT, not a crash', async () => {
    const calls: TRecordedCall[] = []
    const factory = recordingCallerFactory(OK_RESULT, calls)
    for (const bogus of [undefined, null, 'get', 42, []]) {
      const result = await dispatchServiceCall('firestore', bogus, factory)
      expect(result.ok).toBe(false)
      expect(result.error?.code).toBe('INVALID_INPUT')
    }
    expect(calls).toHaveLength(0)
  })

  it('the single-action services accept exactly their one action', async () => {
    for (const service of ['functions', 'pubsub', 'rules'] as const) {
      const action = SERVICE_ACTIONS[service][0]!
      const calls: TRecordedCall[] = []
      const args =
        service === 'functions'
          ? { action, nameOrUrl: 'fn' }
          : service === 'pubsub'
            ? { action, topic: 't', data: {} }
            : { action, service: 'firestore', path: 'p', intent: 'read' }
      await dispatchServiceCall(service, args, recordingCallerFactory(OK_RESULT, calls))
      expect(calls).toHaveLength(1)
    }
  })
})

// ---------------------------------------------------------------------------
// Argument shape validation (mirrors the announced inputSchema)
// ---------------------------------------------------------------------------

describe('dispatch: argument shape validation', () => {
  it('rejects a mistyped dryRun before any caller contact', async () => {
    const calls: TRecordedCall[] = []
    const result = await dispatchServiceCall(
      'firestore',
      { action: 'seed', path: 'products', dryRun: 'yes' },
      recordingCallerFactory(OK_RESULT, calls),
    )
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('INVALID_INPUT')
    expect(calls).toHaveLength(0)
  })

  it('rejects unknown parameters (additionalProperties: false, like the announced schema)', async () => {
    const result = await dispatchServiceCall('firestore', {
      action: 'get',
      path: 'products/abc',
      nope: true,
    }, recordingCallerFactory(OK_RESULT, []))
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('INVALID_INPUT')
  })

  it('rejects pubsub publish without a data payload', async () => {
    const calls: TRecordedCall[] = []
    const result = await dispatchServiceCall(
      'pubsub',
      { action: 'publish', topic: 'events' },
      recordingCallerFactory(OK_RESULT, calls),
    )
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('INVALID_INPUT')
    expect(calls).toHaveLength(0)
  })

  it('rejects functions call without nameOrUrl', async () => {
    const result = await dispatchServiceCall(
      'functions',
      { action: 'call' },
      recordingCallerFactory(OK_RESULT, []),
    )
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('INVALID_INPUT')
  })

  it('rejects rules check with a service outside firestore|storage', async () => {
    const result = await dispatchServiceCall(
      'rules',
      { action: 'check', service: 'rtdb', path: 'p', intent: 'read' },
      recordingCallerFactory(OK_RESULT, []),
    )
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('INVALID_INPUT')
  })
})

// ---------------------------------------------------------------------------
// Result passthrough: same TFiretoolResult, same bytes as the CLI --json output
// ---------------------------------------------------------------------------

describe('dispatch: result passthrough and error-code fidelity', () => {
  it('serializes an ok result with renderJson and isError false', async () => {
    const calls: TRecordedCall[] = []
    const factory = recordingCallerFactory(OK_RESULT, calls)
    const result = await dispatchServiceCall('firestore', { action: 'get', path: 'p/x' }, factory)
    expect(renderJson(result)).toBe(renderJson(OK_RESULT))
    expect(result.ok).toBe(true)
  })

  it('every one of the 7 catalog error codes reaches the caller machine-readably', async () => {
    const codes = [
      'CONTEXT_NOT_FOUND',
      'SERVICE_NOT_CONFIGURED',
      'EMULATOR_NOT_RUNNING',
      'INVALID_INPUT',
      'CONFIRMATION_REQUIRED',
      'RULE_DENIED',
      'AMBIGUOUS_TARGET',
    ] as const
    for (const code of codes) {
      const errorResult: TFiretoolResult = {
        ok: false,
        operation: 'auth.list-users',
        warnings: [],
        error: { code, message: `message for ${code}`, hint: `hint for ${code}` },
      }
      const calls: TRecordedCall[] = []
      const result = await dispatchServiceCall(
        'auth',
        { action: 'list-users' },
        recordingCallerFactory(errorResult, calls),
      )
      expect(result.ok).toBe(false)
      expect(result.error?.code).toBe(code)
      // Machine-readable through the exact serialization the transport uses.
      const parsed = JSON.parse(renderJson(result)) as TFiretoolResult
      expect(parsed.error?.code).toBe(code)
      expect(parsed.error?.hint).toBe(`hint for ${code}`)
    }
  })

  it('isError is the negation of ok in the tool result wrapper', async () => {
    const handlers = createServiceHandlers(recordingCallerFactory(OK_RESULT, []))
    const okResponse = await handlers.firetool_firestore!({ action: 'get', path: 'p/x' })
    expect(okResponse.isError).toBe(false)
    expect(okResponse.content[0]!.text).toBe(renderJson(OK_RESULT))

    const errorResult: TFiretoolResult = {
      ok: false,
      operation: 'firestore.get',
      warnings: [],
      error: { code: 'EMULATOR_NOT_RUNNING', message: 'down' },
    }
    const failingHandlers = createServiceHandlers(recordingCallerFactory(errorResult, []))
    const errorResponse = await failingHandlers.firetool_firestore!({ action: 'get', path: 'p/x' })
    expect(errorResponse.isError).toBe(true)
    expect(errorResponse.content[0]!.text).toBe(renderJson(errorResult))
  })
})

// ---------------------------------------------------------------------------
// Caller resolution
// ---------------------------------------------------------------------------

describe('dispatch: caller resolution', () => {
  it('resolves the caller with process.cwd() at call time, not at handler creation', async () => {
    const cwds: string[] = []
    const factory = recordingCallerFactory(OK_RESULT, [], cwds)
    const handlers = createServiceHandlers(factory)
    await handlers.firetool_firestore!({ action: 'get', path: 'p/x' })
    expect(cwds).toEqual([process.cwd()])
  })

  it('exposes exactly the 7 service tools', async () => {
    const handlers = createServiceHandlers(recordingCallerFactory(OK_RESULT, []))
    expect(Object.keys(handlers).sort()).toEqual(
      [
        'firetool_auth',
        'firetool_firestore',
        'firetool_rtdb',
        'firetool_storage',
        'firetool_functions',
        'firetool_pubsub',
        'firetool_rules',
      ].sort(),
    )
  })
})

// ---------------------------------------------------------------------------
// Guards through the real procedures: same policy, same discovery, no rewrites.
// `net.isPortOpen` is mocked so no real TCP probe leaves the test; every
// network touch below goes through the mock, which the tests count on.
// ---------------------------------------------------------------------------

describe('dispatch: guards through the real procedures and discovery', () => {
  const savedEnv: Record<string, string | undefined> = {}
  const originalIsPortOpen = net.isPortOpen
  let portOpenResponse: (host: string, port: number) => Promise<boolean> = async () => false
  const probeCalls: Array<{ host: string; port: number }> = []

  beforeAll(() => {
    for (const key of Object.keys(process.env)) {
      if (/EMULATOR_HOST|EMULATOR_PORT|FIRETOOL_ALLOWED_EMULATOR_HOSTS/.test(key)) {
        savedEnv[key] = process.env[key]
        delete process.env[key]
      }
    }
    ;(net as { isPortOpen: typeof net.isPortOpen }).isPortOpen = async (host, port) => {
      probeCalls.push({ host, port })
      return portOpenResponse(host, port)
    }
  })

  afterAll(() => {
    ;(net as { isPortOpen: typeof net.isPortOpen }).isPortOpen = originalIsPortOpen
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  function fixtureCaller(dir: string): (cwd: string) => ReturnType<typeof createCaller> {
    return () => createCaller(dir)
  }

  it('refuses a non-local target host through guardSensitiveOperation before any request', async () => {
    portOpenResponse = async () => false
    probeCalls.length = 0
    const result = await dispatchServiceCall(
      'firestore',
      { action: 'get', path: 'products/abc' },
      fixtureCaller(REMOTE_PROJECT),
    )
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('EMULATOR_NOT_RUNNING')
    expect(result.error?.message).toContain('not a local address')
    // Every network touch went through the mock; the procedure returned
    // before any emulator request could be issued.
    expect(probeCalls.some((p) => p.host === 'example.com')).toBe(true)
  })

  it('returns AMBIGUOUS_TARGET with two aliases and no projectId', async () => {
    portOpenResponse = async () => true
    const result = await dispatchServiceCall(
      'firestore',
      { action: 'delete', path: 'products/abc' },
      fixtureCaller(AMBIGUOUS_PROJECT),
    )
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('AMBIGUOUS_TARGET')
  })

  it('proceeds past the ambiguity guard when projectId is provided', async () => {
    portOpenResponse = async () => true
    const result = await dispatchServiceCall(
      'firestore',
      { action: 'delete', path: 'products/abc', projectId: 'demo-alpha' },
      fixtureCaller(AMBIGUOUS_PROJECT),
    )
    // Past the ambiguity guard, the destructive guard is next: without force
    // the operation is refused with CONFIRMATION_REQUIRED and no data touched.
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('CONFIRMATION_REQUIRED')
  })

  it('dryRun on a destructive action mutates nothing and says so in warnings', async () => {
    portOpenResponse = async () => true
    const result = await dispatchServiceCall(
      'firestore',
      { action: 'clear', projectId: 'demo-alpha', dryRun: true },
      fixtureCaller(AMBIGUOUS_PROJECT),
    )
    expect(result.ok).toBe(true)
    expect(result.warnings.some((w) => w.includes('dry-run: no changes were made'))).toBe(true)
  })

  it('blocks a configured-but-not-running emulator with EMULATOR_NOT_RUNNING and the start hint', async () => {
    portOpenResponse = async () => false
    const result = await dispatchServiceCall(
      'firestore',
      { action: 'get', path: 'products/abc' },
      fixtureCaller(DOWN_PROJECT),
    )
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('EMULATOR_NOT_RUNNING')
    expect(result.error?.hint).toContain('firebase emulators:start')
  })

  it('returns SERVICE_NOT_CONFIGURED for a service the project does not declare', async () => {
    portOpenResponse = async () => false
    const result = await dispatchServiceCall(
      'functions',
      { action: 'call', nameOrUrl: 'myFn' },
      fixtureCaller(DOWN_PROJECT),
    )
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('SERVICE_NOT_CONFIGURED')
  })

  it('returns CONTEXT_NOT_FOUND outside a Firebase project', async () => {
    portOpenResponse = async () => false
    const noProjectDir = mkdtempSync(join(tmpdir(), 'firetool-dispatch-noctx-'))
    try {
      const result = await dispatchServiceCall(
        'firestore',
        { action: 'get', path: 'products/abc' },
        fixtureCaller(noProjectDir),
      )
      expect(result.ok).toBe(false)
      expect(result.error?.code).toBe('CONTEXT_NOT_FOUND')
    } finally {
      rmSync(noProjectDir, { recursive: true, force: true })
    }
  })

  it('a destructive action without dryRun or force never reaches the adapter', async () => {
    portOpenResponse = async () => true
    const result = await dispatchServiceCall(
      'storage',
      { action: 'clear', bucket: 'my-bucket', projectId: 'demo-alpha' },
      fixtureCaller(AMBIGUOUS_PROJECT),
    )
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('CONFIRMATION_REQUIRED')
  })
})
