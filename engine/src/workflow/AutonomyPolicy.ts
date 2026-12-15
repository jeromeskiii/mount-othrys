import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TitanMode } from '../modes/types.js'
import type { AutonomyPhase } from './runner.js'

/**
 * Installation policy, never loaded from a target workdir or a worker.
 * The declared copy in .suit/policy.yaml must match this map at the policy gate.
 * Start at today's effective ceiling so existing runs retain their behavior.
 */
export const TITAN_AUTONOMY_CEILINGS: Readonly<Record<TitanMode, AutonomyPhase>> = Object.freeze({
  [TitanMode.ATLAS]: 'autonomous',
  [TitanMode.COEUS]: 'autonomous',
  [TitanMode.HERACLES]: 'autonomous',
  [TitanMode.IAPETUS]: 'autonomous',
  [TitanMode.KRONOS]: 'autonomous',
  [TitanMode.TALOS]: 'autonomous',
  [TitanMode.THEMIS]: 'autonomous',
})

const PHASE_RANK: Readonly<Record<AutonomyPhase, number>> = {
  shadow: 0,
  supervised: 1,
  autonomous: 2,
}

/** No implicit downgrade: a disallowed request must fail before worker spawn. */
export function autonomyAllowed(requested: AutonomyPhase, ceiling: AutonomyPhase): boolean {
  return PHASE_RANK[requested] <= PHASE_RANK[ceiling]
}

/** The policy copy shipped beside the compiled output. */
export function shippedPolicyPath(): string {
  // Compiled code resolves from dist/workflow; tests and ts-node resolve from
  // src/workflow, where the shipped copy sits under the engine's dist/.suit.
  const candidates = [
    join(import.meta.dirname, '..', '.suit', 'policy.yaml'),
    join(import.meta.dirname, '..', '..', 'dist', '.suit', 'policy.yaml'),
  ]
  return candidates.find(candidate => existsSync(candidate)) ?? candidates[0]!
}

/**
 * The declaration this installation enforces.
 *
 * A root that declares its own policy stays authoritative, so the declared -
 * and enforced-boundary gate cannot be bypassed by a packaging fallback. A
 * packed install carries only `dist/`, so the shipped copy answers when the
 * installation root declares nothing.
 */
export function resolvePolicyPath(rootDir: string): string {
  const declared = join(rootDir, '.suit', 'policy.yaml')
  if (existsSync(declared)) return declared
  const shipped = shippedPolicyPath()
  return existsSync(shipped) ? shipped : declared
}

/**
 * Refuse a stale build when the installation's declared ceilings drift.
 * This parses only the narrow policy section; the full YAML parity gate
 * checks every policy field during builds and CI.
 */
export function assertInstallationAutonomyPolicy(rootDir: string): void {
  const lines = readFileSync(resolvePolicyPath(rootDir), 'utf8').split(/\r?\n/)
  const start = lines.findIndex(line => line.trim() === 'titan_autonomy_ceiling:')
  if (start < 0) throw new Error('Installation autonomy policy is missing')
  const declared = new Map<string, AutonomyPhase>()
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) continue
    if (!line.startsWith('  ')) break
    const match = /^  ([a-z]+): (shadow|supervised|autonomous)\s*$/.exec(line)
    if (!match || !match[1] || !match[2] || declared.has(match[1])) {
      throw new Error('Malformed installation autonomy policy')
    }
    declared.set(match[1], match[2] as AutonomyPhase)
  }
  if (declared.size !== Object.keys(TITAN_AUTONOMY_CEILINGS).length
    || Object.entries(TITAN_AUTONOMY_CEILINGS).some(([titan, ceiling]) => declared.get(titan) !== ceiling)) {
    throw new Error('Installation autonomy policy differs from built engine; rebuild and run the policy gate')
  }
}
