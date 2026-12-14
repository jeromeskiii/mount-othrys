import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertInstallationAutonomyPolicy, autonomyAllowed, TITAN_AUTONOMY_CEILINGS } from '../src/workflow/AutonomyPolicy'

describe('installation autonomy policy', () => {
  it('allows lower phases but never silently raises a ceiling', () => {
    expect(autonomyAllowed('shadow', 'supervised')).toBe(true)
    expect(autonomyAllowed('supervised', 'supervised')).toBe(true)
    expect(autonomyAllowed('autonomous', 'supervised')).toBe(false)
  })

  it('refuses a stale or incomplete installation declaration at runtime', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-autonomy-policy-'))
    await mkdir(join(dir, '.suit'))
    const path = join(dir, '.suit', 'policy.yaml')
    const rows = Object.entries(TITAN_AUTONOMY_CEILINGS)
      .map(([titan, phase]) => `  ${titan}: ${phase}`)
      .join('\n')
    await writeFile(path, `version: othrys-policy-v1\ntitan_autonomy_ceiling:\n${rows}\n`)
    expect(() => assertInstallationAutonomyPolicy(dir)).not.toThrow()
    await writeFile(path, `titan_autonomy_ceiling:\n${rows.replace('  talos: autonomous', '  talos: supervised')}\n`)
    expect(() => assertInstallationAutonomyPolicy(dir)).toThrow('differs from built engine')
    await writeFile(path, 'titan_autonomy_ceiling:\n  talos: autonomous\n')
    expect(() => assertInstallationAutonomyPolicy(dir)).toThrow('differs from built engine')
  })
})
