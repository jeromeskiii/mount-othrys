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
 * These are the tools declared by `othrys.tools.ALL_TOOLS`. `toolAccess`
 * and `toolBlocked` below described intent in a private vocabulary that the
 * Python workers never read, so nothing enforced them. `pythonTools` is the
 * vocabulary the engine pins onto each worker, and the guard and the spawn path
 * read it as the one source.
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
   * Absent for caller-supplied registries, which assume 0.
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
   * default. Declaring `['*']` has no spelling here: an unrestricted Titan
   * spells out all five names, which keeps the grant reviewable in diffs.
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
 * The registry injects `triggers`, `keywords`, and `routingPriority` from the
 * canonical routing table (MF-2), so they live in one place and the mode files
 * cannot drift from what the router does.
 */
export type TitanModeSpec = Omit<TitanConfig, 'triggers' | 'keywords' | 'routingPriority'>

export interface RouteResult {
  mode: TitanMode
  reason: string
  config: TitanConfig
}

export type VerificationStatus = 'passed' | 'failed' | 'blocked' | 'skipped'

export interface VerificationCheck {
  name: string
  passed: boolean
  status?: VerificationStatus
  detail: string
}

export type VerificationGitRevision =
  | { status: 'available'; commit: string }
  | { status: 'unavailable'; reason: string }

export type VerificationWorkingTree =
  | { status: 'clean' | 'dirty' }
  | { status: 'unavailable'; reason: string }

export type VerificationToolVersion =
  | { status: 'available'; version: string }
  | { status: 'unavailable'; reason: string }

export interface VerificationToolchainProvenance {
  tool: string
  /** `command` for a tool the verification ran, `target-config` for a referenced one. */
  source?: 'command' | 'target-config'
  result: VerificationToolVersion
}

export type VerificationLockfileProvenance =
  /** `name` holds the target-relative path of the lockfile. */
  | { name: string; status: 'captured'; sha256: string; sizeBytes: number }
  | { name: string; status: 'absent' }
  | { name: string; status: 'unavailable'; reason: string }

export interface VerificationCommandProvenance {
  name: string
  requested: string | null
  effective: string[] | null
  reason?: string
}

export interface VerificationProvenance {
  workdir: string
  gitRevision: VerificationGitRevision
  workingTree?: VerificationWorkingTree
  capturedAt: string
  commands: VerificationCommandProvenance[]
  toolchain?: VerificationToolchainProvenance[]
  lockfiles?: VerificationLockfileProvenance[]
}

export interface VerificationResult {
  passed: boolean
  checks: VerificationCheck[]
  provenance?: VerificationProvenance
}

export interface WorkflowResult {
  mode: TitanMode
  phase: WorkflowPhase
  output: string
  metadata: Record<string, unknown>
  verification: VerificationResult
  status: 'completed' | 'intermediate' | 'needs_review' | 'failed'
}
