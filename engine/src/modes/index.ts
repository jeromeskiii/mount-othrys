export { TitanMode, TitanRole, WorkflowPhase } from './types.js'
export type {
  TitanConfig,
  TitanModeSpec,
  RouteResult,
  VerificationCheck,
  VerificationResult,
  VerificationStatus,
  WorkflowResult,
} from './types.js'
export { TITAN_REGISTRY, LEGACY_ALIASES, getTitan, listTitans } from './registry.js'

export { HERACLES_MODE, HERACLES_SYSTEM_PROMPT } from './heracles.js'
export { TALOS_MODE, TALOS_SYSTEM_PROMPT } from './talos.js'
export { COEUS_MODE, COEUS_SYSTEM_PROMPT } from './coeus.js'
export { THEMIS_MODE, THEMIS_SYSTEM_PROMPT } from './themis.js'
export { ATLAS_MODE, ATLAS_SYSTEM_PROMPT } from './atlas.js'
export { IAPETUS_MODE, IAPETUS_SYSTEM_PROMPT } from './iapetus.js'
export { KRONOS_MODE, KRONOS_SYSTEM_PROMPT } from './kronos.js'
