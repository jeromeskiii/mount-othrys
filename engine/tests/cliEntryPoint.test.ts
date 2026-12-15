import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const run = promisify(execFile)

/**
 * The CLI commands, exercised through the built binary.
 *
 * Every other suite in this repository drives the engine through its classes.
 * The lifecycle wiring — progress to stderr, `--json` staying on stdout, a
 * run that survives a closed stderr — lives in `cli.ts` and only the real
 * entry point reaches it. A unit test of the renderer cannot show that the
 * command still exits zero when nothing is reading its coverage.
 *
 * `dist/cli.js` has to exist, which the build produces. `check-all.sh` builds
 * before it tests for that reason.
 */

const ENGINE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(ENGINE_ROOT, 'dist', 'cli.js')

interface CliResult {
  stdout: string
  stderr: string
  code: number
}

async function cli(args: string[], options: { cwd?: string } = {}): Promise<CliResult> {
  try {
    const { stdout, stderr } = await run('node', [CLI, ...args], {
      encoding: 'utf8',
      cwd: options.cwd ?? process.cwd(),
    })
    return { stdout, stderr, code: 0 }
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: number }
    return { stdout: failed.stdout ?? '', stderr: failed.stderr ?? '', code: failed.code ?? 1 }
  }
}

let workdir: string

beforeEach(async () => {
  workdir = await mkdtemp(join(tmpdir(), 'othrys-cli-'))
})

afterEach(async () => {
  await rm(workdir, { recursive: true, force: true })
})

describe('ask through the built binary', () => {
  it('verifies required workdir files with repeatable --verify-file without --verify', async () => {
    await writeFile(join(workdir, 'evidence.txt'), 'ready')
    const result = await cli([
      'ask', '--dry-run', '--json', '--workdir', workdir,
      '--verify-file', 'evidence.txt', '--verify-file', 'missing.txt', 'inspect this project',
    ])
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'failed',
      verification: { passed: false, checks: [
        { name: 'dry-run', status: 'skipped' },
        { name: 'file:evidence.txt', status: 'passed', detail: 'File exists' },
        { name: 'file:missing.txt', status: 'failed', detail: 'File missing' },
      ] },
    })
    const passing = await cli([
      'ask', '--dry-run', '--json', '--workdir', workdir, '--verify-file', 'evidence.txt', 'inspect this project',
    ])
    expect(passing.code).toBe(0)
    expect(JSON.parse(passing.stdout).verification.checks).toContainEqual(
      expect.objectContaining({ name: 'file:evidence.txt', status: 'passed' }),
    )
  })

  it('rejects --verify-file paths that escape the workdir', async () => {
    const result = await cli([
      'ask', '--dry-run', '--workdir', workdir, '--verify-file', '../outside.txt', 'inspect this project',
    ])
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('--verify-file')
  })

  it('fails a directory check and refuses a symlink that escapes the workdir', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'othrys-outside-'))
    try {
      await mkdir(join(workdir, 'folder'))
      await writeFile(join(outside, 'secret.txt'), 'external')
      await symlink(join(outside, 'secret.txt'), join(workdir, 'escape.txt'))

      const directory = await cli([
        'ask', '--dry-run', '--json', '--workdir', workdir,
        '--verify-file', 'folder', 'inspect this project',
      ])
      expect(directory.code).toBe(1)
      expect(JSON.parse(directory.stdout).verification.checks).toContainEqual(
        expect.objectContaining({ name: 'file:folder', status: 'failed' }),
      )

      // The shared guard treats a symlink escape as invalid input, not as a
      // check that a Titan could later satisfy by writing the file.
      const escape = await cli([
        'ask', '--dry-run', '--workdir', workdir,
        '--verify-file', 'escape.txt', 'inspect this project',
      ])
      expect(escape.code).toBe(1)
      expect(escape.stderr).toContain('--verify-file')
      expect(escape.stderr).toContain('symbolic link')
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('accepts --verify-file on route --execute', async () => {
    await writeFile(join(workdir, 'proof.txt'), 'ready')
    const result = await cli([
      'route', '--execute', '--dry-run', '--json', '--workdir', workdir,
      '--verify-file', 'proof.txt', 'inspect this project',
    ])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('"name": "file:proof.txt"')
    expect(result.stdout).toContain('"status": "passed"')
  })

  it('writes progress to stderr and leaves stdout to the result', async () => {
    const result = await cli(['ask', '--dry-run', '--workdir', workdir, 'inspect this project'])

    expect(result.code).toBe(0)
    // Progress is coverage, so it belongs on stderr.
    expect(result.stderr).toContain('talos')
    expect(result.stderr).toContain('executing')
    // The result keeps stdout, and none of the progress markers leak into it.
    expect(result.stdout).toContain('dry-run: skipped')
    expect(result.stdout).not.toContain('→')
    expect(result.stdout).not.toContain('· executing')
  })

  it('keeps stdout a parseable document with --json and prints no progress', async () => {
    const result = await cli([
      'ask', '--dry-run', '--json', '--workdir', workdir, 'inspect this project',
    ])

    expect(result.code).toBe(0)
    expect(result.stderr).toBe('')
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>
    expect(parsed.mode).toBe('talos')
  })

  it('exits zero when nothing reads its progress stream', async () => {
    // Closing stderr is what a CI runner or a `2>/dev/null` pipeline does. A
    // renderer that throws on a closed stream must not fail the run.
    const result = await run('/bin/sh', [
      '-c', `node ${JSON.stringify(CLI)} ask --dry-run --workdir ${JSON.stringify(workdir)} "x" 2>/dev/null`,
    ], { encoding: 'utf8' })

    expect(result.stdout).toContain('dry-run: skipped')
  })
})

describe('runs list through the built binary', () => {
  async function seedRuns(): Promise<void> {
    const runsDir = join(workdir, '.sisyphus', 'runs')
    await mkdir(runsDir, { recursive: true })
    await writeFile(
      join(runsDir, 'run_keep.json'),
      JSON.stringify({
        id: 'run_keep',
        prompt: 'probe',
        mode: 'talos',
        phase: 'execute',
        status: 'completed',
        startedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
    )
    // What macOS writes on a volume without native extended attributes.
    await writeFile(
      join(runsDir, '._run_keep.json'),
      Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, 0x4d, 0x61, 0x63]),
    )
    await writeFile(join(runsDir, 'run_bad.json'), '{ not json')
  }

  it('lists the records a stray or corrupt file sits beside', async () => {
    await seedRuns()

    const result = await cli(['runs', 'list', '--workdir', workdir])

    expect(result.code).toBe(0)
    expect(result.stdout).toContain('run_keep')
    // The resource fork is not a run, and one bad record must not hide the rest.
    expect(result.stdout).not.toContain('._run_keep')
    expect(result.code).not.toBe(1)
  })

  it('reports an empty listing rather than failing when nothing has run', async () => {
    const result = await cli(['runs', 'list', '--workdir', workdir])
    expect(result.code).toBe(0)
    expect(result.stdout.trim()).toBe('')
  })

  it('still surfaces a corrupt record through runs show', async () => {
    await seedRuns()
    const result = await cli(['runs', 'show', 'run_bad', '--workdir', workdir])
    // `load` stays strict: a corrupt record is an error, not a missing run.
    expect(result.code).not.toBe(0)
  })
})
