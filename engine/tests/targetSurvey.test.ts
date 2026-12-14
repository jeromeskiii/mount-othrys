import { access, chmod, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { surveyTarget } from '../src/workflow/TargetSurvey'

describe('read-only target survey', () => {
  it('discovers the verifier command plan without running target scripts or opening .env', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-tahrir-'))
    const bin = join(workdir, 'bin')
    await mkdir(bin)
    const marker = join(workdir, 'executed')
    const fakeNpm = join(bin, 'npm')
    await writeFile(fakeNpm, `#!/bin/sh\ntouch "${marker}"\n`)
    await chmod(fakeNpm, 0o755)
    await writeFile(join(workdir, 'package.json'), JSON.stringify({
      scripts: { build: 'echo secret', test: 'echo secret' },
    }))
    await writeFile(join(workdir, 'package-lock.json'), '{}')
    await writeFile(join(workdir, '.env'), 'PRIVATE_KEY=do-not-print')
    const report = await surveyTarget(workdir, { path: bin })

    expect(report).toMatchObject({
      status: 'ready',
      detectedFiles: ['package.json', '.env'],
      lockfiles: ['package-lock.json'],
      checks: [
        { name: 'build', argv: ['npm', 'run', 'build'] },
        { name: 'test', argv: ['npm', 'test'] },
      ],
      tools: [{ name: 'npm', available: true }],
      rulingFiles: 0,
    })
    await expect(access(marker)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(JSON.stringify(report)).not.toContain('do-not-print')
    expect(JSON.stringify(report)).not.toContain('echo secret')
    expect(await readFile(fakeNpm, 'utf8')).toContain('touch')
  })

  it('reports missing tools and no-check targets separately', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-tahrir-'))
    const missing = join(workdir, 'empty-bin')
    await mkdir(missing)
    await writeFile(join(workdir, 'package.json'), JSON.stringify({ scripts: { test: 'exit 0' } }))
    expect((await surveyTarget(workdir, { path: missing })).status).toBe('blocked')
    await writeFile(join(workdir, 'package.json'), JSON.stringify({ scripts: {} }))
    expect((await surveyTarget(workdir, { path: missing })).status).toBe('no_checks')
  })
})
