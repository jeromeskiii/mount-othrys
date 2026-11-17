import { describe, expect, it } from 'vitest'
import { buildTitanInvocation, SIBLING_TITAN_DIRS } from '../src/adapters/python-bridge'
import { TITAN_REGISTRY } from '../src/modes/registry'
import type { TitanInput } from '../src/adapters/types'

/**
 * A Titan that imports another Titan must find it in the checkout.
 *
 * The workers import each other (iapetus -> atlas, talos -> atlas and iapetus,
 * kronos -> all of them). Those imports used to resolve only through the
 * editable install, so a checkout that was moved or renamed broke them while
 * the worker still started.
 */
const rootDir = '/repo'
const input: TitanInput = { prompt: 'inspect', workdir: '/work' }

function pythonPathOf(titanKey: keyof typeof TITAN_REGISTRY): string[] {
  const invocation = buildTitanInvocation(TITAN_REGISTRY[titanKey], input, rootDir, {}, {}, {
    provider: 'openai',
  })
  return (invocation.env.PYTHONPATH ?? '').split(':')
}

describe('worker import isolation', () => {
  it('puts every sibling Titan source directory on the worker path', () => {
    const path = pythonPathOf('iapetus')

    for (const sibling of SIBLING_TITAN_DIRS) {
      expect(path, `${sibling}/src is missing from the worker path`).toContain(`${rootDir}/${sibling}/src`)
    }
  })

  it('puts the shared library on the worker path', () => {
    expect(pythonPathOf('talos')).toContain(`${rootDir}/othrys/src`)
  })

  it('keeps the Titan that is running first on the path', () => {
    expect(pythonPathOf('iapetus')[0]).toBe(`${rootDir}/iapetus/src`)
  })

  it('resolves the Atlas import that Iapetus needs', () => {
    // The failure this guards against was `ModuleNotFoundError: No module
    // named 'atlas'` raised before Iapetus could do anything at all.
    expect(pythonPathOf('iapetus')).toContain(`${rootDir}/atlas/src`)
  })

  it('does not forward a hosted credential to a provider that does not use it', () => {
    const invocation = buildTitanInvocation(TITAN_REGISTRY.talos, input, rootDir, {}, {}, {
      provider: 'humanizer',
    })

    expect(invocation.env.OTHRYS_PROVIDER).toBe('humanizer')
    expect(invocation.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(invocation.env.OPENAI_API_KEY).toBeUndefined()
  })

  it('still forwards the key the chosen provider needs', () => {
    const invocation = buildTitanInvocation(TITAN_REGISTRY.talos, input, rootDir, {}, {
      anthropic: 'test-key',
    }, {
      provider: 'anthropic',
    })

    expect(invocation.env.ANTHROPIC_API_KEY).toBe('test-key')
  })
})
