#!/usr/bin/env node
/**
 * Lint the prose the engine carries.
 *
 * The stop-slop rulebook judges sentences, and the engine's source is mostly
 * code: `finally` and `readonly` are language keywords that a prose linter
 * reads as adverbs, and an array literal reads as a staccato sentence. Linting
 * the TypeScript directly therefore reports the syntax, not the writing.
 *
 * This script hands the linter the prose and nothing else. For each source
 * file it renders one line per source line: comments and string literals
 * become prose, and everything else becomes a blank line. The line count is
 * preserved, so a finding points at the exact source line it belongs to.
 *
 * Usage: node scripts/lint-engine-prose.mjs <linter.py> <engine-src-dir>
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** A string literal is prose when it reads like a phrase rather than a token. */
function isProseString(content) {
  return /\s/.test(content) && /[A-Za-z]/.test(content)
}

/** Every complete single-line string literal on a line, in order. */
function singleLineStrings(line) {
  const found = []
  const pattern = /'([^'\\]*)'|"([^"\\]*)"/g
  let match
  while ((match = pattern.exec(line)) !== null) {
    found.push(match[1] ?? match[2] ?? '')
  }
  return found
}

/**
 * Render one source file as prose, keeping the line numbers.
 *
 * Returns an array with one entry per source line.
 */
export function renderProse(source) {
  const lines = source.split('\n')
  const out = new Array(lines.length).fill('')
  let state = 'code'

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const trimmed = line.trim()

    if (state === 'comment') {
      const end = trimmed.indexOf('*/')
      const body = end >= 0 ? trimmed.slice(0, end) : trimmed
      out[index] = body.replace(/^\*\s?/, '').trim()
      if (end >= 0) state = 'code'
      continue
    }

    if (state === 'template') {
      const end = trimmed.lastIndexOf('`')
      out[index] = end >= 0 ? trimmed.slice(0, end) : trimmed
      if (end >= 0) state = 'code'
      continue
    }

    if (trimmed.startsWith('//')) {
      out[index] = trimmed.slice(2).trim()
      continue
    }

    if (trimmed.startsWith('/*')) {
      const end = trimmed.indexOf('*/', 2)
      if (end >= 0) {
        const body = trimmed.slice(2, end).replace(/^\*\s?/, '').trim()
        out[index] = body
      } else {
        state = 'comment'
        const body = trimmed.slice(2).replace(/^\*\s?/, '').trim()
        out[index] = body
      }
      continue
    }

    // A template literal that opens and stays open across lines.
    const opens = line.indexOf('`')
    if (opens >= 0) {
      const closes = line.indexOf('`', opens + 1)
      if (closes < 0) {
        state = 'template'
        out[index] = line.slice(opens + 1).trim()
        continue
      }
      const content = line.slice(opens + 1, closes).trim()
      if (isProseString(content)) out[index] = content
      continue
    }

    const strings = singleLineStrings(line)
    const prose = strings.filter(isProseString)
    if (prose.length > 0) {
      out[index] = prose[prose.length - 1]
    }
  }

  return out
}

export function collectSources(dir) {
  const found = []
  for (const entry of readdirSync(dir)) {
    // AppleDouble metadata files are not TypeScript source, even when the
    // original filename ends in .ts (for example, ._router.test.ts).
    if (entry.startsWith('._')) continue
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) {
      found.push(...collectSources(path))
    } else if (entry.endsWith('.ts')) {
      found.push(path)
    }
  }
  return found
}

function main() {
  const [linter, sourceDir] = process.argv.slice(2)
  if (!linter || !sourceDir) {
    console.error('usage: lint-engine-prose.mjs <linter.py> <engine-src-dir>')
    process.exit(2)
  }

  const root = resolve(sourceDir)
  const scratch = mkdtempSync(join(tmpdir(), 'othrys-engine-prose-'))
  try {
    const sources = collectSources(root)
    for (const path of sources) {
      const rendered = renderProse(readFileSync(path, 'utf8'))
      // The linter only walks prose suffixes when it scans a directory, so
      // each rendering is written with one. The suffix is stripped again when
      // the finding is reported.
      const target = join(scratch, `${relative(root, path)}.md`)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, rendered.join('\n'), 'utf8')
    }

    let output = ''
    let failed = false
    try {
      output = execFileSync('python3', [linter, scratch], { encoding: 'utf8', stdio: 'pipe' })
    } catch (error) {
      failed = true
      output = String(error.stdout ?? '')
      if (!output) output = String(error.stderr ?? '')
    }

    // Report the finding against the source path, not the scratch path.
    const reported = output
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => line.replace(scratch, root).replace(/\.ts\.md:/, '.ts:'))
    for (const line of reported) {
      console.log(line)
    }
    if (failed || reported.length > 0) {
      process.exit(1)
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
