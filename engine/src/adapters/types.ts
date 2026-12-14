import { TitanConfig, TitanMode, VerificationResult } from '../modes/types.js'
import type { EffectiveTaskGrant } from '../workflow/TaskGrant.js'

export interface TitanInput {
  prompt: string
  context?: Record<string, unknown>
  workdir?: string
  session?: string
  signal?: AbortSignal
  correlationId?: string
  taskGrant?: EffectiveTaskGrant
  onToolEvent?: (event: TitanToolEvent) => void
}

export type TitanToolEvent =
  | { type: 'tool:start'; tool: string; input: unknown }
  | { type: 'tool:complete'; tool: string; success: boolean; output: string }

export interface TitanOutput {
  output: string
  metadata: Record<string, unknown>
  passed: boolean
  checks: VerificationResult['checks']
  status?: 'completed' | 'intermediate' | 'needs_review' | 'failed'
}

export interface TitanAdapter {
  name: string
  mode: TitanMode
  execute(input: TitanInput): Promise<TitanOutput>
}

export interface AdapterConfig {
  titan: TitanConfig
  rootDir: string
  pythonVenvs: Record<string, string>
  apiKeys: Record<string, string>
}
