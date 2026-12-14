export { TitanMode, TitanRole, WorkflowPhase } from './modes/types.js'
export type {
  TitanConfig,
  RouteResult,
  VerificationCheck,
  VerificationResult,
  VerificationStatus,
  WorkflowResult,
} from './modes/types.js'

export { TITAN_REGISTRY, LEGACY_ALIASES, getTitan, listTitans } from './modes/registry.js'

export {
  loadRoutingTable,
  routingTitans,
  routingExamples,
  matchRoutingRule,
  routingTableCandidates,
} from './routing/table.js'
export type {
  RoutingEntry,
  RoutingPattern,
  RoutingExample,
  RoutingMatch,
} from './routing/table.js'
export { Router, route, routeExplicit } from './router.js'
export type { RouterOptions } from './router.js'

export { ModeEngine } from './engine/ModeEngine.js'
export type { ModeEngineOptions } from './engine/ModeEngine.js'
export { EventBus } from './engine/EventBus.js'
export type { EngineEvents } from './engine/EventBus.js'

export { WorkflowRunner } from './workflow/runner.js'
export type { AutonomyPhase, WorkflowRunnerOptions } from './workflow/runner.js'
export type { EffectiveTaskGrant, TaskGrant } from './workflow/TaskGrant.js'
export { FileRulingRegister, createRuling, hashRulingText } from './storage/RulingRegister.js'
export type { RunRuling } from './storage/RulingRegister.js'
export { classifyVerificationFailure, runVerifications } from './workflow/verifier.js'
export type { VerifyOptions } from './workflow/verifier.js'
export { guardCommand, guardFilePath, guardScope, parseGuardedCommand } from './workflow/tool-guard.js'
export type { GuardCheck, GuardResult } from './workflow/tool-guard.js'

export { PythonTitanAdapter } from './adapters/python-adapter.js'
export { ThemisAdapter } from './adapters/themis-adapter.js'
export type { TitanAdapter, TitanInput, TitanOutput, AdapterConfig } from './adapters/types.js'
export { spawnPythonTitan, buildTitanInvocation } from './adapters/python-bridge.js'
export type { TitanInvocation } from './adapters/python-bridge.js'
export {
  buildEngineContext,
  serializeEngineContext,
  resolveSystemPrompt,
  CONTEXT_ENV_VAR,
} from './adapters/engineContext.js'
export type { EngineContextEnvelope } from './adapters/engineContext.js'

export type { LLMProvider, LLMRequest, LLMResponse, LLMMessage } from './providers/LLMProvider.js'
export { OpenAIProvider } from './providers/OpenAIProvider.js'
export {
  HumanizerProvider,
  buildHumanizerPrompt,
  verifyHumanizerPromptFingerprint,
  HUMANIZER_INSTRUCTION,
  HUMANIZER_SEPARATOR,
  HUMANIZER_PROMPT_FINGERPRINT,
} from './providers/HumanizerProvider.js'
export type { HumanizerProviderOptions } from './providers/HumanizerProvider.js'

export type { PlanStore, StoredPlan } from './storage/PlanStore.js'
export { FilePlanStore } from './storage/FilePlanStore.js'
export { FileRunJournal, createRunId } from './storage/RunJournal.js'
export type { RunCompletion, RunJournal, RunRecord, RunStatus } from './storage/RunJournal.js'

export type { Tool, ToolContext, ToolResult } from './tools/Tool.js'

export { loadConfig, resolveVenvs } from './config.js'
export type { EngineConfig } from './config.js'

export type { Skill, SkillMetadata, SkillMatch } from './skills/types.js'
export { parseFrontmatter, loadSkillFromFile, discoverSkills, SkillRegistry } from './skills/index.js'

export * from './validation/schemas.js'
export * from './validation/validators.js'
