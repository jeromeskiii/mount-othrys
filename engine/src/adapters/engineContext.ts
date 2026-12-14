/**
 * Engine -> worker context envelope (MF-1).
 *
 * `WorkflowRunner` has always assembled `{ systemPrompt, mode, phase }` into
 * `TitanInput.context`, and the Python bridge always dropped it, so every worker
 * ran with a second system prompt that nobody kept in step with the first.
 * This module
 * serialises that context into a single JSON environment variable that
 * `othrys.llm.BaseLLM` reads, giving the routing layer one source of truth for
 * the mode identity while leaving the worker's own task prompt intact.
 *
 * Mirrored on the Python side by `othrys/src/othrys/context.py`; the composition
 * rule and environment variable name must stay in step.
 */
import type { TitanConfig } from '../modes/types.js'
import type { TitanInput } from './types.js'

export const CONTEXT_ENV_VAR = 'OTHRYS_CONTEXT'

/** Must match `othrys.context.DIRECTIVE_SEPARATOR`. */
export const DIRECTIVE_SEPARATOR = '\n\n---\n\n'

/**
 * The envelope handed to a worker.
 *
 * The worker reads `model`/`thinkingBudget`/`maxTokens` from here.
 * The envelope carries the per-Titan defaults, and explicit engine settings can
 * override the model and budgets without changing direct Python Titan calls.
 */
export interface EngineContextEnvelope {
  mode: string
  phase?: string
  systemPrompt?: string
  provider?: string
  model?: string
  temperature?: number
  thinkingBudget?: number
  maxTokens?: number
}

export interface TitanRuntimeSettings {
  provider?: 'anthropic' | 'openai' | 'humanizer' | 'martllm'
  model?: string
  thinkingBudget?: number
  maxTokens?: number
  timeoutSeconds?: number
}

function readText(source: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = source?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export function buildEngineContext(
  titan: TitanConfig,
  input: TitanInput,
  settings: TitanRuntimeSettings = {},
): EngineContextEnvelope {
  const envelope: EngineContextEnvelope = { mode: String(titan.mode) }

  if (settings.provider) envelope.provider = settings.provider
  const model = settings.model ?? titan.model
  if (model) envelope.model = model
  envelope.thinkingBudget = settings.thinkingBudget ?? titan.thinkingBudget
  envelope.maxTokens = settings.maxTokens ?? titan.maxTokens

  const phase = readText(input.context, 'phase')
  if (phase) envelope.phase = phase

  const systemPrompt = readText(input.context, 'systemPrompt')
  if (systemPrompt) envelope.systemPrompt = systemPrompt

  return envelope
}

export function serializeEngineContext(
  titan: TitanConfig,
  input: TitanInput,
  settings: TitanRuntimeSettings = {},
): string {
  return JSON.stringify(buildEngineContext(titan, input, settings))
}

/**
 * Prepend the engine's routed mode identity to a worker's own system prompt.
 *
 * The worker prompt survives the engine identity: the engine identity is a
 * short directive, while the Titan personas carry the substance. An absent
 * directive returns the worker prompt untouched.
 */
export function resolveSystemPrompt(
  workerPrompt: string,
  context?: Record<string, unknown>,
): string {
  const directive = readText(context, 'systemPrompt')
  if (!directive) return workerPrompt
  if (!workerPrompt.trim()) return directive
  return `${directive}${DIRECTIVE_SEPARATOR}${workerPrompt}`
}
