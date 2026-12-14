#!/usr/bin/env node
/**
 * Print the effective engine boundary as JSON.
 *
 * The guard and the registry enforce the boundary; `.suit/policy.yaml` declares
 * it. `scripts/check-policy-declaration.sh` compares the two, so the
 * declaration cannot drift into a claim the engine does not honour.
 *
 * Usage:
 *   node scripts/policy-declaration.mjs
 */
import { EFFECTIVE_COMMAND_POLICY } from '../dist/workflow/tool-guard.js'
import { EFFECTIVE_TITAN_SCOPES } from '../dist/modes/registry.js'
import { TITAN_AUTONOMY_CEILINGS } from '../dist/workflow/AutonomyPolicy.js'

process.stdout.write(
  `${JSON.stringify({
    commandPolicy: EFFECTIVE_COMMAND_POLICY,
    titanScopes: EFFECTIVE_TITAN_SCOPES,
    titanAutonomyCeilings: TITAN_AUTONOMY_CEILINGS,
  }, null, 2)}\n`,
)
