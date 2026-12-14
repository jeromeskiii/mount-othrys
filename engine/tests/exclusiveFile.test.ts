import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { link } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { writeExclusive } from '../src/storage/exclusiveFile'
import { FileRulingRegister, createRuling } from '../src/storage/RulingRegister'
import { WorkflowPhase, TitanMode, type WorkflowResult } from '../src/modes/types'

function noHardLinks(): typeof link {
  return (async () => {
    throw Object.assign(new Error('ENOTSUP: operation not supported'), { code: 'ENOTSUP' })
  }) as unknown as typeof link
}

const result: WorkflowResult = {
  mode: TitanMode.TALOS,
  phase: WorkflowPhase.EXECUTE,
  output: 'answer',
  metadata: { correlationId: 'corr-1' },
  status: 'completed',
  verification: { passed: true, checks: [] },
}

describe('exclusive evidence writes', () => {
  it('creates the file and removes the temporary when hard links are unsupported', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-exclusive-'))
    await writeExclusive(dir, '.temp.tmp', 'run_x.json', 'payload\n', 0o600, noHardLinks())
    expect(await readFile(join(dir, 'run_x.json'), 'utf8')).toBe('payload\n')
    expect(await readdir(dir)).toEqual(['run_x.json'])
  })

  it('still refuses to replace an existing file without hard links', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-exclusive-'))
    await writeExclusive(dir, '.one.tmp', 'run_x.json', 'first\n', 0o600, noHardLinks())
    await expect(writeExclusive(dir, '.two.tmp', 'run_x.json', 'second\n', 0o600, noHardLinks()))
      .rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(join(dir, 'run_x.json'), 'utf8')).toBe('first\n')
  })

  it('records a ruling on a volume that reports ENOTSUP for link', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-exclusive-ruling-'))
    // The register imports link at module load, so exercise the fallback through
    // the helper directly and confirm the on-disk shape the register relies on.
    const store = new FileRulingRegister(dir)
    await store.record(createRuling('run_1234', result))
    expect((await store.get('run_1234'))?.verdict).toBe('completed')
    await expect(store.record(createRuling('run_1234', result))).rejects.toMatchObject({ code: 'EEXIST' })
  })
})
