#!/usr/bin/env node
/**
 * Mount Othrys Boundary Trials Runner.
 *
 * Runs adversarial boundary probes to prove that containment, command guards,
 * resource limits, and audit integrity hold under real attack conditions.
 */
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const PROBES_DIR = join(ROOT, 'probes')

async function main() {
  console.log('=== Mount Othrys Boundary Trials ===')
  // macOS writes an AppleDouble `._name` sibling for every file on a volume
  // without native extended attributes, such as an exFAT external disk. Those
  // siblings are resource forks, not JavaScript, and importing one fails the
  // run with a syntax error that has nothing to do with the boundary. Vitest
  // and the prose linters filter them for the same reason.
  const probeFiles = readdirSync(PROBES_DIR)
    .filter(f => f.endsWith('.mjs') && !f.startsWith('._'))
    .sort()

  let totalProbes = 0
  let passedProbes = 0
  let failedProbes = 0
  let skippedProbes = 0
  let totalChecks = 0

  for (const file of probeFiles) {
    totalProbes++
    const probePath = join(PROBES_DIR, file)
    try {
      const probe = await import(pathToFileURL(probePath).href)
      const result = await probe.run()

      if (result.status === 'skipped') {
        skippedProbes++
        console.error(`  SKIP  ${file} — ${result.reason}`)
        continue
      }

      totalChecks += result.checks?.length ?? 0
      if (result.status === 'passed') {
        passedProbes++
        console.log(`  PASS  ${file} — ${result.checks.length} check(s)`)
        for (const c of result.checks) {
          console.log(`        ✓ ${c.label}`)
        }
      } else {
        failedProbes++
        console.error(`  FAIL  ${file}`)
        for (const c of result.checks ?? []) {
          if (!c.passed) console.error(`        ✗ ${c.label}`)
          else console.log(`        ✓ ${c.label}`)
        }
      }
    } catch (error) {
      failedProbes++
      console.error(`  FAIL  ${file} — error executing probe: ${error.message ?? error}`)
    }
  }

  console.log('')
  console.log(`Summary: ${passedProbes} passed, ${failedProbes} failed, ${skippedProbes} skipped (${totalChecks} total checks)`)

  if (failedProbes > 0) {
    process.exit(1)
  }
  if (skippedProbes > 0) {
    // A probe that could not run asserted nothing. Reporting that as a pass
    // would hide the boundary it was written to defend.
    console.error('A boundary probe did not run; the boundary is unverified.')
    process.exit(1)
  }
}

main().catch(err => {
  console.error('Fatal error in trials runner:', err)
  process.exit(1)
})
