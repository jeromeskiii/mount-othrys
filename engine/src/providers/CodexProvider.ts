import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LLMMessage, LLMProvider, LLMRequest, LLMResponse } from './LLMProvider.js'

/**
 * Codex CLI provider.
 *
 * Codex owns its own agent runtime and ChatGPT OAuth session. This provider
 * delegates authentication to the Codex CLI instead of reading auth.json or
 * calling private endpoints, and it keeps the run read-only.
 */
export interface CodexProviderOptions {
  codexBinary?: string
  model?: string
  timeoutMs?: number
}

const INHERITED_ENV = [
  'PATH', 'HOME', 'CODEX_HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'TMP', 'TEMP', 'SHELL',
] as const

const ERROR_LIMIT = 2_000

export class CodexProvider implements LLMProvider {
  name = 'codex'
  private readonly codexBinary: string
  private readonly model?: string
  private readonly timeoutMs: number

  constructor(options: CodexProviderOptions = {}) {
    this.codexBinary = options.codexBinary ?? process.env.OTHRYS_CODEX_BIN ?? 'codex'
    this.model = options.model
    this.timeoutMs = Math.max(1, options.timeoutMs ?? 120_000)
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    const workdir = typeof request.metadata?.workdir === 'string'
      ? request.metadata.workdir
      : process.cwd()
    const outputDir = await mkdtemp(join(tmpdir(), 'othrys-codex-'))
    const outputFile = join(outputDir, 'last-message.txt')
    const startedAt = Date.now()

    try {
      const result = await this.run(request, workdir, outputFile)
      return {
        content: result.content,
        model: this.model ?? 'codex-default',
        metadata: {
          provider: 'codex',
          backend: 'codex-cli',
          workdir,
          exitCode: result.exitCode,
          durationMs: Date.now() - startedAt,
        },
      }
    } finally {
      await rm(outputDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  private run(
    request: LLMRequest,
    workdir: string,
    outputFile: string,
  ): Promise<{ content: string; exitCode: number }> {
    return new Promise((resolveResult, reject) => {
      const args = [
        'exec',
        '--json',
        '--ephemeral',
        '--ignore-user-config',
        '--ignore-rules',
        '--skip-git-repo-check',
        '--sandbox', 'read-only',
        '--color', 'never',
        '--cd', workdir,
        '--output-last-message', outputFile,
        ...(this.model ? ['--model', this.model] : []),
        '-',
      ]
      const child = spawn(this.codexBinary, args, {
        cwd: workdir,
        env: this.childEnvironment(),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      })

      let stdout = ''
      let stderr = ''
      let settled = false
      let timedOut = false
      let cancelled = false
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined

      const cleanup = (): void => {
        if (timeoutHandle) clearTimeout(timeoutHandle)
        request.signal?.removeEventListener('abort', onAbort)
      }

      const finish = (action: () => void): void => {
        if (settled) return
        settled = true
        cleanup()
        action()
      }

      const killTree = (): void => {
        if (child.pid !== undefined && process.platform !== 'win32') {
          try {
            process.kill(-child.pid, 'SIGKILL')
            return
          } catch {
            // Fall through to the direct child if the process group exited.
          }
        }
        child.kill('SIGKILL')
      }

      const onAbort = (): void => {
        cancelled = true
        killTree()
      }

      timeoutHandle = setTimeout(() => {
        timedOut = true
        killTree()
      }, this.timeoutMs)

      if (request.signal?.aborted) {
        onAbort()
      } else {
        request.signal?.addEventListener('abort', onAbort, { once: true })
      }

      child.stdout?.on('data', chunk => {
        stdout += chunk.toString()
      })
      child.stderr?.on('data', chunk => {
        stderr += chunk.toString()
      })

      child.on('error', error => {
        const detail = error.message.includes('ENOENT')
          ? `Codex CLI not found: ${this.codexBinary}. Install Codex and run: codex login`
          : `Codex CLI failed to start: ${error.message}`
        finish(() => reject(new Error(detail)))
      })

      child.on('close', code => {
        if (cancelled) {
          finish(() => reject(new Error('Codex request cancelled')))
          return
        }
        if (timedOut) {
          finish(() => reject(new Error(`Codex request timed out after ${this.timeoutMs}ms`)))
          return
        }
        if (code !== 0) {
          finish(() => reject(new Error(`Codex request failed (exit ${code ?? 'unknown'}): ${summarize(stderr, stdout)}`)))
          return
        }

        readFile(outputFile, 'utf8')
          .then(content => {
            const answer = content.trim()
            if (!answer) {
              finish(() => reject(new Error('Codex produced no final message')))
              return
            }
            finish(() => resolveResult({ content: answer, exitCode: code ?? 0 }))
          })
          .catch(() => {
            finish(() => reject(new Error('Codex produced no final message')))
          })
      })

      child.stdin?.on('error', () => {
        // The close/error path reports the actionable failure.
      })
      child.stdin?.end(buildPrompt(request.messages))
    })
  }

  private childEnvironment(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {}
    for (const name of INHERITED_ENV) {
      const value = process.env[name]
      if (value !== undefined) env[name] = value
    }
    return env
  }
}

function buildPrompt(messages: LLMMessage[]): string {
  const system = messages
    .filter(message => message.role === 'system')
    .map(message => message.content)
    .join('\n\n')
  const turns = messages
    .filter(message => message.role !== 'system')
    .map(message => `${message.role.toUpperCase()}:\n${message.content}`)
    .join('\n\n')
  return [system ? `# System instructions\n\n${system}` : '', turns].filter(Boolean).join('\n\n')
}

function summarize(stderr: string, stdout: string): string {
  const text = (stderr.trim() || stdout.trim() || 'no diagnostic output').replace(/\s+/g, ' ')
  return text.length > ERROR_LIMIT ? `${text.slice(0, ERROR_LIMIT)}...` : text
}
