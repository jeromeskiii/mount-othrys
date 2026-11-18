import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnPythonTitan } from '../src/adapters/python-bridge'
import { resolveWorkerNetworkPolicy, WORKER_NETWORK_ENV_VAR } from '../src/adapters/workerNetwork'
import { TITAN_REGISTRY } from '../src/modes/registry'
import type { TitanConfig } from '../src/modes/types'

/**
 * Worker egress control.
 *
 * A worker with network access can reach every endpoint the host can reach.
 * The sandbox denies the network when the engine does not ask for it, so the
 * policy below decides whether a worker keeps egress at all.
 */
describe('worker network policy', () => {
  it('keeps egress by default and denies it on request', () => {
    expect(resolveWorkerNetworkPolicy({})).toBe('allow')
    expect(resolveWorkerNetworkPolicy({ [WORKER_NETWORK_ENV_VAR]: 'auto' })).toBe('allow')
    expect(resolveWorkerNetworkPolicy({ [WORKER_NETWORK_ENV_VAR]: 'allow' })).toBe('allow')
    expect(resolveWorkerNetworkPolicy({ [WORKER_NETWORK_ENV_VAR]: 'deny' })).toBe('deny')
  })

  it('fails closed on an unrecognized policy value', () => {
    expect(resolveWorkerNetworkPolicy({ [WORKER_NETWORK_ENV_VAR]: 'maybe' })).toBe('deny')
    expect(resolveWorkerNetworkPolicy({ [WORKER_NETWORK_ENV_VAR]: 'DENY' })).toBe('deny')
  })
})

function sandboxAvailable(): boolean {
  if (process.platform === 'darwin') return existsSync('/usr/bin/sandbox-exec')
  if (process.platform === 'linux') {
    return ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap'].some(existsSync)
  }
  return false
}

describe('worker egress enforcement', () => {
  const workdir = mkdtempSync(join(tmpdir(), 'othrys-worker-network-'))
  let script = ''
  let port = 0
  let server: ReturnType<typeof createServer> | undefined
  let previousPolicy: string | undefined

  beforeAll(async () => {
    server = createServer((socket) => socket.end())
    await new Promise<void>((resolve) => {
      server?.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    port = typeof address === 'object' && address ? address.port : 0
    script = join(workdir, 'network-probe.py')
    writeFileSync(script, [
      '#!/usr/bin/env python3',
      'import json',
      'import socket',
      '',
      'try:',
      `    connection = socket.create_connection(("127.0.0.1", ${port}), timeout=5)`,
      '    connection.close()',
      '    connected = True',
      'except OSError:',
      '    connected = False',
      '',
      'print(json.dumps({"output": "network probe", "passed": True, "metadata": {"connected": connected}}))',
      '',
    ].join('\n'), 'utf8')
    chmodSync(script, 0o755)
  })

  afterAll(() => {
    server?.close()
    if (previousPolicy === undefined) delete process.env[WORKER_NETWORK_ENV_VAR]
    else process.env[WORKER_NETWORK_ENV_VAR] = previousPolicy
    rmSync(workdir, { recursive: true, force: true })
  })

  async function probe(policy: string): Promise<{ connected: boolean; recorded: string }> {
    previousPolicy = process.env[WORKER_NETWORK_ENV_VAR]
    process.env[WORKER_NETWORK_ENV_VAR] = policy
    const titan: TitanConfig = { ...TITAN_REGISTRY.talos, pythonBinary: script }
    const result = await spawnPythonTitan(titan, { prompt: 'probe', workdir }, '/repo', {}, {})
    return {
      connected: result.metadata.connected === true,
      recorded: String(result.metadata.workerNetwork ?? ''),
    }
  }

  it('denies a worker the network when the policy says deny', async () => {
    const outcome = await probe('deny')

    expect(outcome.connected).toBe(false)
    expect(outcome.recorded).toBe('deny')
  }, { timeout: 30_000 })

  it('keeps egress available when the policy says allow', async () => {
    const outcome = await probe('allow')

    expect(outcome.recorded).toBe('allow')
    expect(outcome.connected).toBe(sandboxAvailable())
  }, { timeout: 30_000 })
})
