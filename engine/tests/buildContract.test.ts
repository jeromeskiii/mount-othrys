import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Build-break regression coverage.
 *
 * Nothing in the suite used to run the real `npm run build` end to end: the
 * gate built the packages, but a contributor running only `npm test` could
 * merge a compile break, or a build that stops emitting the entries the CLI
 * declares as its bin. This test runs the actual build script and asserts the
 * artefacts the wrapper and the archived harnesses depend on.
 */
const engineRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

describe('engine build contract', () => {
  it(
    'runs npm run build and emits the declared entry points',
    { timeout: 120_000 },
    () => {
      execFileSync('npm', ['run', 'build'], {
        cwd: engineRoot,
        stdio: 'pipe',
        encoding: 'utf8',
      })

      for (const artefact of [
        'dist/cli.js', // bin/mount-othrys execs this
        'dist/index.js',
        'dist/index.d.ts',
        'dist/routing/routing.table.json', // copied by the sync step (G-3)
      ]) {
        expect(existsSync(join(engineRoot, artefact)), artefact).toBe(true)
      }

      const packageJson = JSON.parse(readFileSync(join(engineRoot, 'package.json'), 'utf8'))
      expect(packageJson.files).toContain('dist')
      const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], {
        cwd: engineRoot,
        encoding: 'utf8',
      }))[0]
      expect(packed.files.some((file: { path: string }) => file.path === 'dist/cli.js')).toBe(true)
    },
  )
})
