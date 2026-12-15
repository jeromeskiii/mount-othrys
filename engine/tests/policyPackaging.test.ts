import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { resolvePolicyPath, shippedPolicyPath } from '../src/workflow/AutonomyPolicy'

const engineRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoPolicy = resolve(engineRoot, '..', '.suit', 'policy.yaml')

describe('policy packaging', () => {
  it('copies the declared policy into a build output directory', () => {
    const out = mkdtempSync(join(tmpdir(), 'othrys-policy-out-'))
    execFileSync('node', [join(engineRoot, 'scripts', 'copy-policy.mjs'), '--out', out])
    expect(readFileSync(join(out, 'policy.yaml'), 'utf8')).toBe(readFileSync(repoPolicy, 'utf8'))
  })

  it('includes the shipped policy in the packed file list', () => {
    execFileSync('node', [join(engineRoot, 'scripts', 'copy-policy.mjs')])
    const packed = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: engineRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    })
    const files = (JSON.parse(packed) as Array<{ files: Array<{ path: string }> }>)[0]!.files
      .map(entry => entry.path)
    expect(files).toContain('dist/.suit/policy.yaml')
  })

  it('prefers an installation declaration and falls back to the shipped copy', () => {
    const root = mkdtempSync(join(tmpdir(), 'othrys-policy-root-'))
    expect(resolvePolicyPath(root)).toBe(shippedPolicyPath())

    mkdirSync(join(root, '.suit'))
    const declared = join(root, '.suit', 'policy.yaml')
    writeFileSync(declared, 'titan_autonomy_ceiling:\n')
    expect(existsSync(declared)).toBe(true)
    expect(resolvePolicyPath(root)).toBe(declared)
  })
})
