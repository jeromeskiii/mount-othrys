import { describe, expect, it } from 'vitest'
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
})
