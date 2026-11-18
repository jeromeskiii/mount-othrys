/**
 * Worker network policy.
 *
 * A Titan worker needs egress for its provider request, so the engine has
 * always given the worker network access. That leaves every other endpoint
 * reachable as well, which no current sandbox can narrow to the provider
 * address: Seatbelt and bubblewrap allow or deny the network, they do not
 * filter it by host.
 *
 * This policy makes the decision explicit and enforceable. `deny` runs the
 * worker without network access, which the platform sandbox does enforce.
 * `allow` keeps today's behaviour.
 */

export type WorkerNetworkPolicy = 'allow' | 'deny'

export const WORKER_NETWORK_ENV_VAR = 'OTHRYS_WORKER_NETWORK'

/**
 * Resolve the worker network policy.
 *
 * An unset value or `auto` keeps the current behaviour, because every
 * provider path needs egress. `deny` removes it. Any other value fails
 * closed and denies the network, so a typo cannot open egress by accident.
 */
export function resolveWorkerNetworkPolicy(env: NodeJS.ProcessEnv = process.env): WorkerNetworkPolicy {
  const raw = (env[WORKER_NETWORK_ENV_VAR] ?? '').trim().toLowerCase()
  if (raw === '' || raw === 'auto' || raw === 'allow') return 'allow'
  return 'deny'
}
