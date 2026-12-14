import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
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

function runGate(declarationPath = declaration): { failed: boolean; output: string } {
  try {
    execFileSync('bash', [gate], {
      encoding: 'utf8', stdio: 'pipe',
      env: { ...process.env, OTHRYS_POLICY_DECLARATION: declarationPath },
    })
    return { failed: false, output: '' }
  } catch (error) {
    return { failed: true, output: String((error as { stderr?: Buffer }).stderr ?? '') }
  }
}

function runGateWith(content: string): { failed: boolean; output: string; after: string } {
  const scratch = mkdtempSync(join(tmpdir(), 'othrys-policy-test-'))
  const file = join(scratch, 'policy.yaml')
  try {
    writeFileSync(file, content, 'utf8')
    const result = runGate(file)
    return { ...result, after: readFileSync(file, 'utf8') }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

describe('declared policy', () => {
  it('matches the boundary the engine enforces', () => {
    const output = execFileSync('bash', [gate], { encoding: 'utf8', stdio: 'pipe' })

    expect(output).toContain('PASS: declared policy matches the enforced boundary')
  })

  it('fails when the declaration widens the boundary', () => {
    const original = readFileSync(declaration, 'utf8')
    const widened = original.replace(/^ {2}- cat$/m, '  - cat\n  - curl')
    expect(widened).not.toBe(original)

    const { failed, output } = runGateWith(widened)
    expect(failed, 'the gate accepted a widened declaration').toBe(true)
    expect(output).toContain('allowed_executables')
  })

  it('fails when the blocked-tool declaration drifts from the engine', () => {
    const original = readFileSync(declaration, 'utf8')
    // Themis blocks four tools in the engine; the declaration loses one.
    const drifted = original.replace(
      '  themis:\n    - delegate_task\n    - edit\n    - task\n    - write\n',
      '  themis:\n    - delegate_task\n    - edit\n    - task\n',
    )
    expect(drifted).not.toBe(original)

    const { failed, output } = runGateWith(drifted)
    expect(failed, 'the gate accepted a drifted blocked-tool declaration').toBe(true)
    expect(output).toContain('titan_tool_blocked')
  })

  it('fails when a Titan ceiling declaration differs from the enforced policy', () => {
    const original = readFileSync(declaration, 'utf8')
    const drifted = original.replace(/^  talos: autonomous$/m, '  talos: supervised')
    expect(drifted).not.toBe(original)
    const { failed, output } = runGateWith(drifted)
    expect(failed).toBe(true)
    expect(output).toContain('titan_autonomy_ceiling.talos')
  })

  it('leaves the declaration unchanged after a failed check', () => {
    const original = readFileSync(declaration, 'utf8')
    const widened = original.replace(/^ {2}- cat$/m, '  - cat\n  - curl')
    const { after } = runGateWith(widened)
    expect(after).toBe(widened)
    expect(readFileSync(declaration, 'utf8')).toBe(original)
  })
})
