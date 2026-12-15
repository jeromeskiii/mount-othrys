import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guardCommand, guardFilePath, guardScope } from '../src/workflow/tool-guard'

describe('tool guard', () => {
  it('allows normal commands', () => {
    expect(guardCommand('npm test').allowed).toBe(true)
  })

  it('blocks dangerous commands', () => {
    const result = guardCommand('rm -rf /')
    expect(result.allowed).toBe(false)
    expect(result.blockedReason).toMatch(/Blocked command/)
  })

  it('blocks rm with double spaces', () => {
    const result = guardCommand('rm  -rf  /')
    expect(result.allowed).toBe(false)
  })

  it('blocks commands outside the governed validation allowlist', () => {
    expect(guardCommand('rm -rf /tmp/safe_dir').allowed).toBe(false)
    expect(guardCommand('rm -rf ./node_modules').allowed).toBe(false)
  })

  it('blocks all git push commands', () => {
    expect(guardCommand('git push --force').allowed).toBe(false)
    expect(guardCommand('git push --force-with-lease').allowed).toBe(false)
  })

  it('allows paths inside workdir', () => {
    const result = guardFilePath('/tmp/project/file.txt', '/tmp/project')
    expect(result.allowed).toBe(true)
  })

  it('blocks paths outside workdir', () => {
    const result = guardFilePath('/tmp/other/file.txt', '/tmp/project')
    expect(result.allowed).toBe(false)
  })

  it('blocks path traversal via ..', () => {
    const result = guardFilePath('../../../etc/passwd', '/tmp/project')
    expect(result.allowed).toBe(false)
  })

  it('checks containment before blocked-prefix substrings', () => {
    const root = mkdtempSync(join(tmpdir(), 'othrys-guard-etc-'))
    const workdir = join(root, 'etc', 'project')
    mkdirSync(join(workdir, 'src'), { recursive: true })
    writeFileSync(join(workdir, 'src', 'file.txt'), 'ok')

    expect(guardFilePath(join(workdir, 'src', 'file.txt'), workdir).allowed).toBe(true)
    expect(guardFilePath('src/file.txt', workdir).allowed).toBe(true)
  })

  it('matches a workdir prefix only on a path segment boundary', () => {
    const root = mkdtempSync(join(tmpdir(), 'othrys-guard-seg-'))
    const workdir = join(root, 'project')
    mkdirSync(workdir, { recursive: true })
    expect(guardFilePath(join(root, 'project-evil', 'file.txt'), workdir).allowed).toBe(false)
  })

  it('re-checks the canonical path so a symlink cannot leave the workdir', () => {
    const root = mkdtempSync(join(tmpdir(), 'othrys-guard-link-'))
    const workdir = join(root, 'project')
    const outside = join(root, 'outside')
    mkdirSync(workdir, { recursive: true })
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'secret.txt'), 'external')
    symlinkSync(outside, join(workdir, 'escape'))

    expect(guardFilePath('escape/secret.txt', workdir).allowed).toBe(false)
    expect(guardFilePath('missing-dir/file.txt', workdir).allowed).toBe(true)
  })

  it('allows a contained cargo target directory and refuses an escaping one', () => {
    expect(guardCommand('cargo test --target-dir out/target').allowed).toBe(true)
    expect(guardCommand('cargo test --target-dir=out/target').allowed).toBe(true)
    expect(guardCommand('cargo test --target-dir /tmp/out').allowed).toBe(false)
    expect(guardCommand('cargo test --target-dir ../out').allowed).toBe(false)
    expect(guardCommand('cargo test --target /tmp/out').allowed).toBe(false)
  })

  it('matches the Python command policy for representative commands', () => {
    expect(guardCommand('pytest tests/../outside').allowed).toBe(false)
    expect(guardCommand('python3 -c "import os"').allowed).toBe(false)
    expect(guardCommand('git status --git-dir=/tmp/outside').allowed).toBe(false)
    expect(guardCommand('npm run test').allowed).toBe(true)
    expect(guardCommand('python3 -m pytest tests').allowed).toBe(true)
    expect(guardCommand('git diff --output=review.txt').allowed).toBe(false)
  })

  it('parses quoted arguments before applying path safety checks', () => {
    expect(guardCommand("cat '/etc/passwd'").allowed).toBe(false)
    expect(guardCommand("python3 -m pytest '../outside'").allowed).toBe(false)
    expect(guardCommand("npm test -- '--run'").allowed).toBe(true)
  })

  it('rejects unterminated quoting', () => {
    const result = guardCommand("python3 -m pytest 'tests")
    expect(result.allowed).toBe(false)
    expect(result.blockedReason).toContain('invalid command syntax')
  })

  it('blocks write scope for Themis', () => {
    const result = guardScope('themis', 'write')
    expect(result.allowed).toBe(false)
  })

  it('allows full access for Talos', () => {
    const result = guardScope('talos', 'write')
    expect(result.allowed).toBe(true)
  })

  it('refuses search options that name a program to run', () => {
    // rg --pre executes its argument for every file read and --hostname-bin
    // executes its argument to resolve the hostname, so an allowlisted
    // read-only search becomes arbitrary execution.
    for (const command of [
      'rg --pre sh target .',
      'rg --pre=cat target .',
      'rg -pre=cat target .',
      'rg --hostname-bin=sh target .',
      'rg --hostname-bin sh target .',
      'rg --pre-glob * target .',
    ]) {
      const result = guardCommand(command)
      expect(result.allowed, command).toBe(false)
      expect(result.blockedReason, command).toContain('runs another program')
    }

    // A word that merely starts with the refused name is a different option.
    expect(guardCommand('rg --prebuilt target .').allowed).toBe(true)
  })

  it('restricts uv run to the programs it may execute', () => {
    expect(guardCommand('uv run sh').allowed).toBe(false)
    expect(guardCommand('uv run python -c "import os"').allowed).toBe(false)
    expect(guardCommand('uv run --package evil sh').allowed).toBe(false)
    expect(guardCommand('uv run').allowed).toBe(false)

    expect(guardCommand('uv run pytest tests -q').allowed).toBe(true)
    expect(guardCommand('uv run python -m pytest tests').allowed).toBe(true)
  })

  it('does not treat git branch as read-only', () => {
    // git branch NAME creates a branch and -u rewrites the configuration.
    expect(guardCommand('git branch evilbranch').allowed).toBe(false)
    expect(guardCommand('git branch -u origin/main x').allowed).toBe(false)
    expect(guardCommand('git log --oneline -5').allowed).toBe(true)
  })
})
