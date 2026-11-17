import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The declared boundary must be the enforced boundary.
 *
 * `.suit/policy.yaml` states what the engine refuses. The gate in
 * `scripts/check-policy-declaration.sh` compares it against the lists the
 * engine actually uses. These tests run that gate, so the declaration cannot
 * drift into a claim the engine does not honour.
 */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const gate = resolve(repoRoot, 'scripts', 'check-policy-declaration.sh')
const declaration = resolve(repoRoot, '.suit', 'policy.yaml')

describe('declared policy', () => {
  it('matches the boundary the engine enforces', () => {
    const output = execFileSync('bash', [gate], { encoding: 'utf8', stdio: 'pipe' })

    expect(output).toContain('PASS: declared policy matches the enforced boundary')
  })

  it('fails when the declaration widens the boundary', () => {
    const original = readFileSync(declaration, 'utf8')
    const widened = original.replace(/^ {2}- cat$/m, '  - cat\n  - curl')
    expect(widened).not.toBe(original)

    writeFileSync(declaration, widened, 'utf8')
    try {
      let failed = false
      let output = ''
      try {
        execFileSync('bash', [gate], { encoding: 'utf8', stdio: 'pipe' })
      } catch (error) {
        failed = true
        output = String((error as { stderr?: Buffer }).stderr ?? '')
      }
      expect(failed, 'the gate accepted a widened declaration').toBe(true)
      expect(output).toContain('allowed_executables')
    } finally {
      writeFileSync(declaration, original, 'utf8')
    }
  })

  it('leaves the declaration unchanged after a failed check', () => {
    const original = readFileSync(declaration, 'utf8')
    const widened = original.replace(/^ {2}- cat$/m, '  - cat\n  - curl')
    writeFileSync(declaration, widened, 'utf8')
    let afterGate = ''
    try {
      try {
        execFileSync('bash', [gate], { encoding: 'utf8', stdio: 'pipe' })
      } catch {
        // The widened declaration is rejected; that is the point of the check.
      }
      // The gate must not rewrite the declaration it is checking.
      afterGate = readFileSync(declaration, 'utf8')
    } finally {
      writeFileSync(declaration, original, 'utf8')
    }
    expect(afterGate).toBe(widened)
    expect(readFileSync(declaration, 'utf8')).toBe(original)
  })
})
