import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexProvider } from '../src/providers/CodexProvider'

const created: string[] = []

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'othrys-codex-test-'))
  created.push(dir)
  return dir
}

afterEach(async () => {
  vi.unstubAllEnvs()
  while (created.length) {
    await rm(created.pop() as string, { recursive: true, force: true })
  }
})

async function fakeCodex(source: string): Promise<string> {
  const dir = await scratch()
  const script = join(dir, 'codex')
  await writeFile(script, `#!/usr/bin/env node\n${source}\n`)
  await chmod(script, 0o755)
  return script
}

const CAPTURE_SCRIPT = `
const fs = require('node:fs')
const path = require('node:path')
const capture = process.env.CAPTURE_DIR || ${JSON.stringify('__CAPTURE__')}
const args = process.argv.slice(2)
fs.writeFileSync(path.join(capture, 'args.json'), JSON.stringify(args))
fs.writeFileSync(path.join(capture, 'env.json'), JSON.stringify(process.env))
let stdin = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => { stdin += chunk })
process.stdin.on('end', () => {
  fs.writeFileSync(path.join(capture, 'stdin.txt'), stdin)
  const index = args.indexOf('--output-last-message')
  if (index >= 0) fs.writeFileSync(args[index + 1], 'fake answer\\n')
  process.exit(0)
})
`

describe('CodexProvider', () => {
  it('runs read-only, keeps secrets out of the child, and reads the final message', async () => {
    const capture = await scratch()
    const workdir = await scratch()
    const script = await fakeCodex(CAPTURE_SCRIPT.replace('__CAPTURE__', capture))
    vi.stubEnv('OPENAI_API_KEY', 'secret-should-not-pass')
    vi.stubEnv('ANTHROPIC_API_KEY', 'secret-should-not-pass')

    const provider = new CodexProvider({ codexBinary: script, model: 'test-model', timeoutMs: 5_000 })
    const response = await provider.complete({
      messages: [
        { role: 'system', content: 'system instructions' },
        { role: 'user', content: 'review this design' },
      ],
      metadata: { workdir },
    })

    expect(response.content).toBe('fake answer')
    expect(response.metadata).toMatchObject({ provider: 'codex', backend: 'codex-cli', workdir })
    const args = JSON.parse(await readFile(join(capture, 'args.json'), 'utf8')) as string[]
    expect(args.slice(0, 2)).toEqual(['exec', '--json'])
    expect(args).toEqual(expect.arrayContaining([
      '--ephemeral',
      '--ignore-user-config',
      '--ignore-rules',
      '--skip-git-repo-check',
      '--sandbox', 'read-only',
      '--color', 'never',
      '--model', 'test-model',
      '--cd', workdir,
      '-',
    ]))
    expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox')
    expect(args).not.toContain('review this design')

    const stdin = await readFile(join(capture, 'stdin.txt'), 'utf8')
    expect(stdin).toContain('system instructions')
    expect(stdin).toContain('USER:\nreview this design')

    const env = JSON.parse(await readFile(join(capture, 'env.json'), 'utf8')) as Record<string, string>
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
  })

  it('reports a missing Codex binary with a login hint', async () => {
    const dir = await scratch()
    const provider = new CodexProvider({ codexBinary: join(dir, 'missing'), timeoutMs: 1_000 })

    await expect(provider.complete({ messages: [{ role: 'user', content: 'hello' }] }))
      .rejects.toThrow(/Codex CLI not found.*codex login/i)
  })

  it('reports a non-zero exit with the Codex diagnostic', async () => {
    const script = await fakeCodex(`
process.stderr.write('Codex OAuth is not available\\n')
process.exit(3)
`)
    const provider = new CodexProvider({ codexBinary: script, timeoutMs: 1_000 })

    await expect(provider.complete({ messages: [{ role: 'user', content: 'hello' }] }))
      .rejects.toThrow(/exit 3.*Codex OAuth is not available/i)
  })

  it('rejects an empty final-message file', async () => {
    const script = await fakeCodex('process.exit(0)')
    const provider = new CodexProvider({ codexBinary: script, timeoutMs: 1_000 })

    await expect(provider.complete({ messages: [{ role: 'user', content: 'hello' }] }))
      .rejects.toThrow(/no final message/i)
  })

  it('times out and kills the process tree', async () => {
    const script = await fakeCodex('setTimeout(() => {}, 10000)')
    const provider = new CodexProvider({ codexBinary: script, timeoutMs: 50 })

    await expect(provider.complete({ messages: [{ role: 'user', content: 'hello' }] }))
      .rejects.toThrow(/timed out/i)
  })

  it('cancels an active request through its signal', async () => {
    const script = await fakeCodex('setTimeout(() => {}, 10000)')
    const provider = new CodexProvider({ codexBinary: script, timeoutMs: 5_000 })
    const controller = new AbortController()
    const pending = provider.complete({
      messages: [{ role: 'user', content: 'hello' }],
      signal: controller.signal,
    })
    await new Promise(resolve => setTimeout(resolve, 50))
    controller.abort()

    await expect(pending).rejects.toThrow(/cancelled/i)
  })
})
