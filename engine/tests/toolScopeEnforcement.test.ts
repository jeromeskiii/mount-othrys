import { describe, expect, it } from 'vitest'
import { buildTitanInvocation } from '../src/adapters/python-bridge'
import { guardScope, resolveAllowedTools } from '../src/workflow/tool-guard'
import { TITAN_REGISTRY } from '../src/modes/registry'
import { ALLOWED_TOOLS_ENV_VAR, PYTHON_TOOLS } from '../src/modes/types'
import type { TitanInput } from '../src/adapters/types'

/**
 * D-3 regression coverage.
 *
 * Before this suite the tool permission model was advisory: `toolAccess` and
 * `toolBlocked` described intent in a vocabulary no Python worker read, and
 * `guardScope` had no callers. These tests pin the enforceable version — the
 * engine resolves an allowlist from the registry and hands it to every worker
 * on every spawn.
 */

const input: TitanInput = { prompt: 'inspect the repo', workdir: '/tmp/example' }

describe('tool scope enforcement (D-3)', () => {
  it('every declared tool belongs to the canonical vocabulary', () => {
    for (const titan of Object.values(TITAN_REGISTRY)) {
      for (const tool of titan.pythonTools) {
        expect(PYTHON_TOOLS).toContain(tool)
      }
      expect(titan.pythonTools.length).toBeGreaterThan(0)
    }
  })

  it('never repeats a tool within a grant', () => {
    for (const titan of Object.values(TITAN_REGISTRY)) {
      expect(new Set(titan.pythonTools).size).toBe(titan.pythonTools.length)
    }
  })

  it('keeps the orchestrator and the consult-only Titans read-only', () => {
    expect(resolveAllowedTools('atlas')).toEqual(['read', 'list_dir'])
    expect(resolveAllowedTools('themis')).toEqual(['read', 'list_dir'])
    for (const blocked of ['bash', 'write', 'edit']) {
      expect(resolveAllowedTools('atlas')).not.toContain(blocked)
      expect(guardScope('atlas', blocked as never).allowed).toBe(false)
      expect(guardScope('themis', blocked as never).allowed).toBe(false)
    }
  })

  it('gives the planning Titan writes but no shell', () => {
    expect(resolveAllowedTools('coeus')).toEqual(['read', 'write', 'list_dir'])
    expect(guardScope('coeus', 'write').allowed).toBe(true)
    expect(guardScope('coeus', 'bash').allowed).toBe(false)
    expect(guardScope('coeus', 'edit').allowed).toBe(false)
  })

  it('grants the executing Titans the full vocabulary', () => {
    for (const mode of ['heracles', 'iapetus', 'kronos', 'talos']) {
      expect(resolveAllowedTools(mode)).toEqual([...PYTHON_TOOLS])
      expect(guardScope(mode, 'bash').allowed).toBe(true)
      expect(guardScope(mode, 'edit').allowed).toBe(true)
    }
  })

  it('fails closed for an unknown mode', () => {
    expect(resolveAllowedTools('does-not-exist')).toEqual([])
    expect(guardScope('does-not-exist', 'bash').allowed).toBe(false)
  })

  it('pins the allowlist into every spawn environment', () => {
    for (const [mode, titan] of Object.entries(TITAN_REGISTRY)) {
      const invocation = buildTitanInvocation(titan, input, '/repo', {}, {})
      expect(invocation.env[ALLOWED_TOOLS_ENV_VAR], `missing for ${mode}`).toBeDefined()
      expect(invocation.env[ALLOWED_TOOLS_ENV_VAR]).toBe(titan.pythonTools.join(','))
    }
  })

  it('is fail-closed when the registry lookup cannot resolve', () => {
    const unknown = { ...TITAN_REGISTRY.atlas, mode: 'not-a-real-mode' as never }
    const invocation = buildTitanInvocation(unknown, input, '/repo', {}, {})
    // An empty string, not a missing key: the worker treats absence as
    // "unrestricted", so the variable must always be written.
    expect(invocation.env[ALLOWED_TOOLS_ENV_VAR]).toBe('')
  })

  it('derives the grant from the registry, never from the request', () => {
    const tampered = {
      ...input,
      pythonTools: ["bash", "write", "edit"],
    } as unknown as TitanInput
    const invocation = buildTitanInvocation(TITAN_REGISTRY.atlas, tampered, '/repo', {}, {})
    expect(invocation.env[ALLOWED_TOOLS_ENV_VAR]).toBe('read,list_dir')
  })

  it('agrees with the guard on every mode and tool pair', () => {
    for (const [mode, titan] of Object.entries(TITAN_REGISTRY)) {
      for (const tool of PYTHON_TOOLS) {
        expect(
          guardScope(mode, tool).allowed,
          `${mode} / ${tool}`,
        ).toBe(titan.pythonTools.includes(tool))
      }
    }
  })
})