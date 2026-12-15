import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { FileRunJournal } from '../src/storage/RunJournal'
import { WorkflowPhase } from '../src/modes/types'

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js')

/**
 * A listing opens one file per record. Opening all of them at once hits
 * EMFILE on a low descriptor limit, and the listing's corrupt-file tolerance
 * would then swallow the missing records as if they never existed.
 *
 * The proof runs the built CLI under `ulimit -n 64` with 200 intact records
 * plus one corrupt record: every intact record must still appear.
 */
describe('run journal listing under a low descriptor limit', () => {
  it('lists every intact record and still tolerates a corrupt file', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-journal-pool-'))
    const journal = new FileRunJournal(workdir)
    const now = '2026-01-01T00:00:00.000Z'
    for (let index = 0; index < 200; index += 1) {
      await journal.start({
        id: `run_${String(index).padStart(8, '0')}`,
        prompt: 'probe',
        mode: 'talos',
        phase: WorkflowPhase.EXECUTE,
        status: 'completed',
        startedAt: now,
        updatedAt: now,
      })
    }
    await writeFile(join(workdir, '.sisyphus', 'runs', 'run_corrupt.json'), '{ not json')

    const output = execFileSync('/bin/sh', [
      '-c',
      `ulimit -n 64 && node ${JSON.stringify(CLI)} runs list --workdir ${JSON.stringify(workdir)} --json`,
    ], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })

    expect(JSON.parse(output)).toHaveLength(200)
  }, 120_000)
})
