import { createCaller } from '../../server/caller.ts'
import { renderJson } from '../../render/index.ts'
import type { TFiretoolResult } from '../../shared/types.ts'
import type { TMcpToolResult } from '../types.ts'

export const DOCTOR_TOOL_NAME = 'firetool_doctor' as const

/**
 * The slice of the tRPC caller `firetool_doctor` needs, structural so tests
 * can inject a fake (including one that throws).
 */
export type TDiagnosticsCaller = {
  diagnostics: {
    getContext: (input: { cwd: string }) => Promise<TFiretoolResult>
  }
}

/**
 * Handle `firetool_doctor` over `diagnostics.getContext`.
 *
 * `cwd` is resolved at call time — never at startup — so the diagnosis always
 * reflects the directory the session is in when the agent asks. The result is
 * serialized with the same `renderJson` that produces the CLI `--json` output,
 * and `isError` is the negation of `ok`.
 */
export function createDoctorHandler(
  callerFactory: (cwd: string) => TDiagnosticsCaller = createCaller,
) {
  return async (_arguments?: unknown): Promise<TMcpToolResult> => {
    const cwd = process.cwd()
    const result = await callerFactory(cwd).diagnostics.getContext({ cwd })
    return {
      content: [{ type: 'text', text: renderJson(result) }],
      isError: !result.ok,
    }
  }
}
