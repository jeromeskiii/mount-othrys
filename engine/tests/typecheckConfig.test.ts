import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The engine's `typecheck` script must load the test tree.
 *
 * `tsconfig.json` emits `src/` only, so a plain `tsc --noEmit` never reads a
 * test file and cannot fail on one. `tsconfig.test.json` exists to typecheck
 * tests with Bundler resolution; this guard keeps it wired so later plans
 * cannot quietly add untyped tests again.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('typecheck wiring', () => {
  it('typechecks src and tests through tsconfig.test.json', () => {
    const config = JSON.parse(readFileSync(join(root, 'tsconfig.test.json'), 'utf8')) as {
      include?: string[]
    }
    expect(config.include).toContain('tests/**/*.ts')
    expect(config.include).toContain('src/**/*.ts')

    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>
    }
    expect(pkg.scripts?.typecheck).toContain('tsconfig.test.json')
  })
})
