import { z } from 'zod'
import { createCaller } from '../server/caller.ts'
import { renderJson } from '../render/index.ts'
import {
  SERVICE_ACTIONS,
} from '../shared/actions.ts'
import {
  AuthExecuteInputSchema,
  ServiceExecuteInputSchema,
  FunctionsCallInputSchema,
  PubSubPublishInputSchema,
  RulesCheckInputSchema,
} from '../shared/schemas.ts'
import type { TFiretoolResult, TServiceName } from '../shared/types.ts'
import { SERVICE_ORDER } from './catalog.ts'
import type { TMcpToolName, TMcpToolResult } from './types.ts'
import type { TToolHandler } from './handlers/call.ts'

/**
 * Dispatcher for the 7 service tools: translate MCP tool arguments into tRPC
 * procedure inputs and return the procedure's `TFiretoolResult` untouched.
 *
 * This layer only translates arguments — no emulator logic, no local-only
 * policy, no error catalog is reimplemented here. Every guarantee (context
 * discovery, `guardSensitiveOperation`, `assertConfirmed`,
 * `assertUnambiguousTarget`, host classification) keeps living in the
 * procedures, exactly where the CLI exercises it.
 *
 * `action` is validated here for all seven services before any emulator
 * contact: `functions`, `pubsub` and `rules` have no `action` field in their
 * procedures and could not produce the INVALID_INPUT-with-valid-actions error
 * on their own. The procedures keep their internal checks as defense in
 * depth.
 */

export type TServiceExecuteInput = z.output<typeof ServiceExecuteInputSchema>
export type TAuthExecuteInput = z.output<typeof AuthExecuteInputSchema>
export type TFunctionsCallInput = z.output<typeof FunctionsCallInputSchema>
export type TPubSubPublishInput = z.output<typeof PubSubPublishInputSchema>
export type TRulesCheckInput = z.output<typeof RulesCheckInputSchema>

/**
 * The slice of the tRPC caller the service tools need, structural so tests
 * can inject a fake (including a recording one).
 */
export type TServiceCaller = {
  auth: { execute: (input: TAuthExecuteInput) => Promise<TFiretoolResult> }
  firestore: { execute: (input: TServiceExecuteInput) => Promise<TFiretoolResult> }
  rtdb: { execute: (input: TServiceExecuteInput) => Promise<TFiretoolResult> }
  storage: { execute: (input: TServiceExecuteInput) => Promise<TFiretoolResult> }
  functions: { invoke: (input: TFunctionsCallInput) => Promise<TFiretoolResult> }
  pubsub: { publish: (input: TPubSubPublishInput) => Promise<TFiretoolResult> }
  rules: { check: (input: TRulesCheckInput) => Promise<TFiretoolResult> }
}

export type TServiceToolName = Exclude<TMcpToolName, 'firetool_doctor'>

// ---------------------------------------------------------------------------
// Argument schemas — mirror the properties each tool announces in tools/list
// ---------------------------------------------------------------------------

const COMMON_ARGS = {
  action: z.string(),
  projectId: z.string().optional(),
} as const

const ServiceToolArgs = {
  auth: z.strictObject({
    ...COMMON_ARGS,
    uid: z.string().optional(),
    data: z.unknown().optional(),
    force: z.boolean().optional(),
  }),
  firestore: z.strictObject({
    ...COMMON_ARGS,
    path: z.string().optional(),
    data: z.unknown().optional(),
    dryRun: z.boolean().optional(),
    force: z.boolean().optional(),
  }),
  rtdb: z.strictObject({
    ...COMMON_ARGS,
    path: z.string().optional(),
    data: z.unknown().optional(),
    dryRun: z.boolean().optional(),
    force: z.boolean().optional(),
  }),
  storage: z.strictObject({
    ...COMMON_ARGS,
    path: z.string().optional(),
    bucket: z.string().optional(),
    filePath: z.string().optional(),
    data: z.unknown().optional(),
    dryRun: z.boolean().optional(),
    force: z.boolean().optional(),
  }),
  functions: z.strictObject({
    ...COMMON_ARGS,
    nameOrUrl: z.string(),
    data: z.unknown().optional(),
  }),
  pubsub: z.strictObject({
    ...COMMON_ARGS,
    topic: z.string(),
    data: z.unknown().optional(),
    attributes: z.record(z.string(), z.string()).optional(),
  }),
  rules: z.strictObject({
    ...COMMON_ARGS,
    service: z.enum(['firestore', 'storage']),
    path: z.string(),
    intent: z.string(),
    bucket: z.string().optional(),
    auth: z.unknown().optional(),
  }),
} as const

// ---------------------------------------------------------------------------
// Error results — INVALID_INPUT only, mirroring the procedures' own wording
// ---------------------------------------------------------------------------

function invalidActionResult(service: TServiceName, action: unknown): TFiretoolResult {
  return {
    ok: false,
    operation: `${service}.${action ?? '(missing)'}`,
    target: { service },
    warnings: [],
    error: {
      code: 'INVALID_INPUT',
      message:
        action === undefined
          ? `Missing required "action" parameter for ${service}.`
          : `Unknown ${service} action "${action}".`,
      hint: `Valid actions: ${SERVICE_ACTIONS[service].join(', ')}.`,
    },
  }
}

function invalidShapeResult(
  service: TServiceName,
  action: string,
  issues: Array<{ path: Array<string | number | symbol>; message: string }>,
): TFiretoolResult {
  const formatted = issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
  return {
    ok: false,
    operation: `${service}.${action}`,
    target: { service },
    warnings: [],
    error: {
      code: 'INVALID_INPUT',
      message: `Invalid arguments for ${service}.${action}: ${formatted.join('; ')}.`,
      hint: 'Check the tool input schema from tools/list for the accepted parameters.',
    },
  }
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Dispatch one service tool call: validate `action` and argument shapes,
 * translate the arguments into the procedure input, and invoke the procedure
 * through a caller resolved at call time (`process.cwd()`, never startup).
 *
 * Returns the procedure's `TFiretoolResult` untouched — parity with the CLI
 * for the same input and emulator state is the contract.
 */
export async function dispatchServiceCall(
  service: TServiceName,
  rawArgs: unknown,
  callerFactory: (cwd: string) => TServiceCaller = createCaller,
): Promise<TFiretoolResult> {
  const args = isRecord(rawArgs) ? rawArgs : null
  const action = args !== null && typeof args.action === 'string' ? args.action : undefined

  // Action validation happens in the MCP layer, before any emulator contact.
  if (action === undefined || !(SERVICE_ACTIONS[service] as readonly string[]).includes(action)) {
    return invalidActionResult(service, action)
  }

  // The caller is resolved at call time so each tool call sees the directory
  // the session is in when the agent asks, exactly like a CLI invocation.
  const caller = callerFactory(process.cwd())

  switch (service) {
    case 'auth': {
      const parsed = ServiceToolArgs.auth.safeParse(args)
      if (!parsed.success) return invalidShapeResult(service, action, parsed.error.issues)
      const toolArgs = parsed.data
      return caller.auth.execute({
        action: toolArgs.action,
        target: { service: 'auth', identifier: toolArgs.uid, projectId: toolArgs.projectId },
        data: toolArgs.data,
        force: toolArgs.force,
      })
    }

    case 'firestore': {
      const parsed = ServiceToolArgs.firestore.safeParse(args)
      if (!parsed.success) return invalidShapeResult(service, action, parsed.error.issues)
      const toolArgs = parsed.data
      return caller.firestore.execute({
        action: toolArgs.action,
        target: { service: 'firestore', resourcePath: toolArgs.path, projectId: toolArgs.projectId },
        data: toolArgs.data,
        dryRun: toolArgs.dryRun,
        force: toolArgs.force,
      })
    }

    case 'rtdb': {
      const parsed = ServiceToolArgs.rtdb.safeParse(args)
      if (!parsed.success) return invalidShapeResult(service, action, parsed.error.issues)
      const toolArgs = parsed.data
      return caller.rtdb.execute({
        action: toolArgs.action,
        target: { service: 'rtdb', resourcePath: toolArgs.path, projectId: toolArgs.projectId },
        data: toolArgs.data,
        dryRun: toolArgs.dryRun,
        force: toolArgs.force,
      })
    }

    case 'storage': {
      const parsed = ServiceToolArgs.storage.safeParse(args)
      if (!parsed.success) return invalidShapeResult(service, action, parsed.error.issues)
      const toolArgs = parsed.data
      return caller.storage.execute({
        action: toolArgs.action,
        target: {
          service: 'storage',
          identifier: toolArgs.bucket,
          resourcePath: toolArgs.path,
          projectId: toolArgs.projectId,
        },
        data: toolArgs.data,
        filePath: toolArgs.filePath,
        dryRun: toolArgs.dryRun,
        force: toolArgs.force,
      })
    }

    case 'functions': {
      const parsed = ServiceToolArgs.functions.safeParse(args)
      if (!parsed.success) return invalidShapeResult(service, action, parsed.error.issues)
      const toolArgs = parsed.data
      return caller.functions.invoke({
        nameOrUrl: toolArgs.nameOrUrl,
        data: toolArgs.data,
      })
    }

    case 'pubsub': {
      const parsed = ServiceToolArgs.pubsub.safeParse(args)
      if (!parsed.success) return invalidShapeResult(service, action, parsed.error.issues)
      const toolArgs = parsed.data
      if (toolArgs.data === undefined) {
        return {
          ok: false,
          operation: 'pubsub.publish',
          target: { service: 'pubsub' },
          warnings: [],
          error: {
            code: 'INVALID_INPUT',
            message: '"publish" requires a data payload.',
            hint: 'Pass the message payload via the data parameter.',
          },
        }
      }
      return caller.pubsub.publish({
        topic: toolArgs.topic,
        data: toolArgs.data,
        attributes: toolArgs.attributes,
      })
    }

    case 'rules': {
      const parsed = ServiceToolArgs.rules.safeParse(args)
      if (!parsed.success) return invalidShapeResult(service, action, parsed.error.issues)
      const toolArgs = parsed.data
      return caller.rules.check({
        service: toolArgs.service,
        target: {
          service: toolArgs.service,
          resourcePath: toolArgs.path,
          identifier: toolArgs.bucket,
          projectId: toolArgs.projectId,
        },
        intent: toolArgs.intent,
        auth: toolArgs.auth,
      })
    }
  }
}

/** Wrap a `TFiretoolResult` as a `tools/call` response: renderJson text, isError = !ok. */
export function toToolResult(result: TFiretoolResult): TMcpToolResult {
  return {
    content: [{ type: 'text', text: renderJson(result) }],
    isError: !result.ok,
  }
}

/**
 * Build the 7 service tool handlers, keyed by tool name, ready to spread into
 * `createCallToolHandler`.
 */
export function createServiceHandlers(
  callerFactory: (cwd: string) => TServiceCaller = createCaller,
): Record<TServiceToolName, TToolHandler> {
  const handlers = {} as Record<TServiceToolName, TToolHandler>
  for (const service of SERVICE_ORDER) {
    handlers[`firetool_${service}` as TServiceToolName] = async (rawArgs: unknown) =>
      toToolResult(await dispatchServiceCall(service, rawArgs, callerFactory))
  }
  return handlers
}
