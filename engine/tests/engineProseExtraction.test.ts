import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error - the extractor is a plain script, not a typed module
import { collectSources, renderProse } from '../../scripts/lint-engine-prose.mjs'

/**
 * The engine's prose extractor.
 *
 * A prose linter reads TypeScript as prose, so `finally` and `readonly` come
 * back as adverbs and an array literal as a staccato sentence. The extractor
 * renders the prose of a source file and blanks the code, keeping the line
 * numbers so a finding points at the line it belongs to.
 */
describe('engine prose extraction', () => {
  it('keeps one rendered line per source line', () => {
    const source = ['const a = 1', '', '// A comment.', 'const b = 2'].join('\n')
    const rendered = renderProse(source)

    expect(rendered).toHaveLength(source.split('\n').length)
  })

  it('renders a line comment as prose', () => {
    const rendered = renderProse('// The worker reads its scope from the registry.\n')

    expect(rendered[0]).toBe('The worker reads its scope from the registry.')
  })

  it('renders a block comment as prose', () => {
    const source = ['/**', ' * The chain breaks when somebody edits an entry.', ' */', 'const a = 1'].join('\n')
    const rendered = renderProse(source)

    expect(rendered[1]).toBe('The chain breaks when somebody edits an entry.')
  })

  it('renders a string literal that reads like a phrase', () => {
    const rendered = renderProse("  description: 'Fast default execution: classifies and implements',\n")

    expect(rendered[0]).toBe('Fast default execution: classifies and implements')
  })

  it('blanks a string literal that reads like a token', () => {
    const rendered = renderProse("  const url = 'http://127.0.0.1:8080'\n")

    expect(rendered[0]).toBe('')
  })

  it('blanks code', () => {
    const source = ['export function go() {', '  return 1', '}'].join('\n')
    const rendered = renderProse(source)

    expect(rendered.every((line: string) => line === '')).toBe(true)
  })

  it('blanks a keyword that a prose linter would read as an adverb', () => {
    const rendered = renderProse('  } finally {\n')

    expect(rendered[0]).toBe('')
  })

  it('renders the body of a multi-line prompt', () => {
    const source = [
      'export const PROMPT = `You are Talos of Mount Othrys.',
      '',
      'Hold the workflow until completion.`',
      'const x = 1',
    ].join('\n')
    const rendered = renderProse(source)

    expect(rendered[0]).toBe('You are Talos of Mount Othrys.')
    expect(rendered[2]).toBe('Hold the workflow until completion.')
    expect(rendered[3]).toBe('')
  })

  it('ignores AppleDouble files and directories when collecting TypeScript', () => {
    const root = mkdtempSync(join(tmpdir(), 'engine-prose-sources-'))
    try {
      mkdirSync(join(root, '._metadata-dir'))
      writeFileSync(join(root, 'main.ts'), 'const value = 1')
      writeFileSync(join(root, '._main.test.ts'), 'not TypeScript source')
      writeFileSync(join(root, '._metadata-dir', 'nested.ts'), 'not source')

      expect(collectSources(root).map((path: string) => path.slice(root.length + 1))).toEqual([
        'main.ts',
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
