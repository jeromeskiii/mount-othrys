import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { appendFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { AuditTrail } from '../src/storage/AuditTrail'

/**
 * P0-1 regression coverage.
 *
 * bin/mount-othrys used to launch the engine by running its TypeScript source
 * through a transpiler that no manifest declares and that this repository does
 * not vendor. The CLI therefore worked only because a machine happened to have
 * that transpiler installed globally or in the npx cache, and a clean machine
 * had to fetch it from the registry (or fail offline). The wrapper now execs
 * the entry point engine/package.json already declares as its bin, which
 * `npm run build` emits.
 */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const wrapper = join(repoRoot, 'bin', 'mount-othrys')
const enginePkg = join(repoRoot, 'engine', 'package.json')

describe('CLI wrapper packaging (P0-1)', () => {
  it('does not shell out to an undeclared transpiler', () => {
    // Comments are allowed to discuss the previous mechanism; only executable
    // lines are constrained, so this cannot be satisfied by editing prose.
    const commandLines = readFileSync(wrapper, 'utf8')
      .split('\n')
      .filter(line => !line.trimStart().startsWith('#'))
      .join('\n')

    expect(commandLines).not.toContain('npx')
    expect(commandLines).not.toMatch(/\btsx\b/)
  })

  it('execs the same entry point the engine declares as its bin', () => {
    const { bin } = JSON.parse(readFileSync(enginePkg, 'utf8')) as { bin: Record<string, string> }
    const declared = Object.values(bin)[0]
    const script = readFileSync(wrapper, 'utf8')

    // The wrapper must stay pointed at the engine's own declared bin; a change
    // to either side alone is a drift the CLI would not survive.
    expect(declared).toBe('./dist/cli.js')
    expect(script).toContain(declared.replace('./', ''))
  })

  it('passes the read-only survey command through the operator wrapper', () => {
    const output = execFileSync(wrapper, ['tahrir', '--help'], { encoding: 'utf8' })
    expect(output).toContain('Survey target checks')
  })

  it('exposes installation autonomy ceilings through the wrapper', () => {
    const output = execFileSync(wrapper, ['autonomy', 'status', '--json'], { encoding: 'utf8' })
    const ceilings = JSON.parse(output) as Record<string, string>
    expect(ceilings.talos).toBe('autonomous')
    expect(ceilings.kronos).toBe('autonomous')
  })

  it('exits non-zero naming the build command when the engine is unbuilt', () => {
    // Mirror just the wrapper, so its sibling engine/dist/cli.js is absent.
    const sandbox = mkdtempSync(join(tmpdir(), 'othrys-wrapper-'))
    mkdirSync(join(sandbox, 'bin'))
    const copied = join(sandbox, 'bin', 'mount-othrys')
    copyFileSync(wrapper, copied)
    chmodSync(copied, 0o755)

    let status = 0
    let output = ''
    try {
      output = execFileSync(copied, ['route', 'plan this feature'], { stdio: 'pipe', encoding: 'utf8' })
    } catch (error) {
      const failure = error as { status?: number; stdout?: string }
      status = failure.status ?? 0
      output = failure.stdout ?? ''
    } finally {
      rmSync(sandbox, { recursive: true, force: true })
    }

    expect(status).not.toBe(0)
    expect(output).toContain('npm run build')
  })

  it('passes audit list through the operator wrapper and keeps the broken-trail refusal', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-wrapper-audit-'))
    const trail = new AuditTrail(workdir)
    await trail.append({ subject: 'run_a', action: 'run.started', operator: 'cli', correlationId: 'corr_a' })

    const listed = execFileSync(wrapper, ['audit', 'list', '--workdir', workdir, '--json'], { encoding: 'utf8' })
    expect(JSON.parse(listed)).toMatchObject([{ subject: 'run_a', correlationId: 'corr_a' }])

    await appendFile(trail.path, 'not json\n')
    const refused = spawnSync(wrapper, ['audit', 'list', '--workdir', workdir], { encoding: 'utf8' })
    expect(refused.status).toBe(1)
    expect(refused.stdout).toBe('')
    expect(refused.stderr).toContain('audit trail is broken at entry 1')
  })

  it('still rejects an unknown wrapper command', () => {
    const result = spawnSync(wrapper, ['not-a-command'], { encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('Unknown command: not-a-command')
  })
})
