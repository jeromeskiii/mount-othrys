import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { spawnPythonTitan, summarizeFailure } from '../src/adapters/python-bridge'
import { TITAN_REGISTRY } from '../src/modes/registry'
import type { TitanConfig } from '../src/modes/types'

/**
 * D-4 regression coverage.
 *
 * A failing Python worker used to have its stderr (usually a full traceback)
 * forwarded verbatim as the run's `output`, which then landed on the CLI's
 * stdout. Failures must surface as one concise line, with the full text kept
 * in `metadata.stderr` only.
 */
const sandbox = mkdtempSync(join(tmpdir(), 'othrys-failure-'))
afterAll(() => rmSync(sandbox, { recursive: true, force: true }))

const TRACEBACK = [
  'Traceback (most recent call last):',
  '  File "cli.py", line 324, in main',
  '    args.func(args)',
  'RuntimeError: boom',
].join('\n')

describe('titan failure output (D-4)', () => {
  it('summarizes worker stderr to its last meaningful line', () => {
    expect(summarizeFailure(`${TRACEBACK}\n`, 1)).toBe('RuntimeError: boom')
    expect(summarizeFailure('', 3)).toBe('Exit code 3')
    expect(summarizeFailure('x'.repeat(400), 1)).toHaveLength(300)
  })

  it('keeps the raw traceback out of the run output and check detail', async () => {
    const script = join(sandbox, 'crash.sh')
    writeFileSync(
      script,
      `#!/bin/sh\ncat <<'STDERR' 1>&2\n${TRACEBACK}\nSTDERR\nexit 1\n`,
      'utf8',
    )
    chmodSync(script, 0o755)

    const titan: TitanConfig = { ...TITAN_REGISTRY.talos, pythonBinary: script }
    const result = await spawnPythonTitan(
      titan,
      { prompt: 'probe', workdir: sandbox },
      '/repo',
      {},
      {},
    )

    expect(result.passed).toBe(false)
    expect(result.output).toBe('Titan failed (exit code 1)')
    expect(result.output).not.toContain('Traceback')
    expect(String(result.metadata['stderr'])).toContain('Traceback')
    expect(result.checks[0]?.detail).toBe('RuntimeError: boom')
    expect(result.checks[0]?.detail).not.toContain('Traceback')
  })

  it('distinguishes a structured refusal with response text without approving it', async () => {
    const script = join(sandbox, 'refuse.sh')
    writeFileSync(script, '#!/bin/sh\nprintf \'%s\\n\' \'{"status":"failed","passed":false,"summary":"the answer","error":"Refused: shell syntax is not permitted"}\'\nexit 2\n')
    chmodSync(script, 0o755)
    const result = await spawnPythonTitan(
      { ...TITAN_REGISTRY.talos, pythonBinary: script },
      { prompt: 'probe', workdir: sandbox },
      '/repo', {}, {},
    )
    expect(result).toMatchObject({
      output: 'the answer',
      status: 'needs_review',
      passed: false,
      checks: [{ name: 'policy', passed: false, detail: 'Refused: shell syntax is not permitted' }],
    })
  })

  it('keeps malformed or empty-answer refusals failed', async () => {
    const script = join(sandbox, 'empty-refusal.sh')
    writeFileSync(script, '#!/bin/sh\nprintf \'%s\\n\' \'{"status":"failed","passed":false,"error":"Refused: shell syntax is not permitted"}\'\nexit 2\n')
    chmodSync(script, 0o755)
    const result = await spawnPythonTitan(
      { ...TITAN_REGISTRY.talos, pythonBinary: script },
      { prompt: 'probe', workdir: sandbox },
      '/repo', {}, {},
    )
    expect(result.passed).toBe(false)
    expect(result.status).not.toBe('needs_review')
  })
})
