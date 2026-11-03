export enum TitanMode {
  HERACLES = 'heracles',
  TALOS = 'talos',
  COEUS = 'coeus',
  THEMIS = 'themis',
  ATLAS = 'atlas',
  IAPETUS = 'iapetus',
  KRONOS = 'kronos',
}

export enum TitanRole {
  EXECUTOR = 'executor',
  PLANNER = 'planner',
  ADVISOR = 'advisor',
  ORCHESTRATOR = 'orchestrator',
}

export enum WorkflowPhase {
  ROUTE = 'route',
  PLAN = 'plan',
  ADVISE = 'advise',
  EXECUTE = 'execute',
  ORCHESTRATE = 'orchestrate',
  VERIFY = 'verify',
}

/**
 * Canonical Python worker tool names (D-3).
 *
 * These are exactly the tools declared by `othrys.tools.ALL_TOOLS`. `toolAccess`
 * and `toolBlocked` below described intent in a private vocabulary that the
 * Python workers never read, so nothing enforced them. `pythonTools` is the
 * vocabulary the engine actually pins onto each worker, and it is the single
 * source the guard and the spawn path both read.
 */
export const PYTHON_TOOLS = ['bash', 'read', 'write', 'edit', 'list_dir'] as const

export type PythonTool = (typeof PYTHON_TOOLS)[number]

/** Environment variable carrying the resolved allowlist into a Python worker. */
export const ALLOWED_TOOLS_ENV_VAR = 'OTHRYS_ALLOWED_TOOLS'

/** Environment variable carrying the enforced write roots into a Python worker. */
export const WRITABLE_PATHS_ENV_VAR = 'OTHRYS_WRITABLE_PATHS'

export interface TitanConfig {
  mode: TitanMode
  name: string
  role: TitanRole
  description: string
  adapterType: 'python' | 'native' | 'llm'
  pythonModule?: string
  pythonBinary?: string
  defaultSubcommand: string

  /**
   * Regex triggers used by Router, sourced from the canonical routing table
   * (MF-2). Precedence is by `routingPriority`, not declaration order.
   */
  triggers: RegExp[]

  /**
   * Human-readable trigger keywords for CLI display and simple consumers.
   * Derived from the canonical routing table alongside `triggers`.
   */
  keywords: string[]

  /**
   * Relative routing precedence, sourced from the canonical routing table
   * (MF-2). The highest matching weight wins; ties fall back to registry order.
   * Absent for caller-supplied registries, where 0 is assumed.
   */
  routingPriority?: number

  /**
   * Full system prompt injected into native/LLM execution.
   */
  systemPrompt: string

  /**
   * Tool permission policy.
   *
   * Descriptive only: `toolAccess`/`toolBlocked` drive prompts and CLI display,
   * but the enforced policy is `pythonTools` below.
   */
  toolAccess: string[]
  toolBlocked: string[]
  writablePaths: string[]

  /**
   * The exact Python tool allowlist enforced inside this Titan's worker (D-3).
   *
   * The engine serialises this into `OTHRYS_ALLOWED_TOOLS` on every spawn and
   * the worker may only narrow it further, so a Titan cannot acquire a tool by
   * default. Declaring `['*']` is deliberately not expressible here: an
   * unrestricted Titan spells out all five names, which keeps the grant
   * reviewable in diffs.
   */
  pythonTools: PythonTool[]

  requiresPlan: boolean
  requiresVerification: boolean

  model?: string
  temperature: number
  thinkingBudget: number
  maxTokens: number
}

/**
 * A Titan's static definition without its routing data.
 *
 * `triggers`, `keywords`, and `routingPriority` are injected by the registry from
 * the canonical routing table (MF-2), so they exist in exactly one place and the
 * mode files cannot drift from what the router actually does.
 */
export type TitanModeSpec = Omit<TitanConfig, 'triggers' | 'keywords' | 'routingPriority'>

export interface RouteResult {
  mode: TitanMode
  reason: string
  config: TitanConfig
}

export interface VerificationCheck {
  name: string
  passed: boolean
  detail: string
}

export interface VerificationResult {
  passed: boolean
  checks: VerificationCheck[]
}

export interface WorkflowResult {
  mode: TitanMode
  phase: WorkflowPhase
  output: string
  metadata: Record<string, unknown>
  verification: VerificationResult
  status: 'completed' | 'intermediate' | 'failed'
}
