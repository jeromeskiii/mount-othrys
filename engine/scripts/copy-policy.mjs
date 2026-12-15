#!/usr/bin/env node
/**
 * Copy the declared installation policy into the engine's build output (007).
 *
 * The policy gates runtime autonomy ceilings. A packed install carries only
 * `dist/`, so a policy that lives solely at `<repo>/.suit/policy.yaml` is
 * missing exactly where the engine needs it. The shipped copy lives beside the
 * compiled output; the runtime falls back to it only when the installation root
 * declares no policy of its own.
 *
 * Runs as part of `npm run build`, after `tsc`. Pass `--out <dir>` to target a
 * different directory (used by the packaging test).
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const engineRoot = resolve(here, '..')
const SOURCE = resolve(engineRoot, '..', '.suit', 'policy.yaml')

function resolveOutDir(argv) {
  const flag = argv.indexOf('--out')
  if (flag === -1) return join(engineRoot, 'dist', '.suit')
  const value = argv[flag + 1]
  if (!value) {
    console.error('[copy-policy] --out requires a directory')
    process.exit(2)
  }
  return resolve(value)
}

if (!existsSync(SOURCE)) {
  console.error(`[copy-policy] declared policy not found at ${SOURCE}`)
  process.exit(1)
}

const outDir = resolveOutDir(process.argv.slice(2))
const target = join(outDir, 'policy.yaml')

mkdirSync(outDir, { recursive: true })
copyFileSync(SOURCE, target)
console.log(`[copy-policy] copied ${SOURCE} -> ${target}`)
