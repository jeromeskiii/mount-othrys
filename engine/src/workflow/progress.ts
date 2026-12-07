import { EventBus } from '../engine/EventBus.js'
import type { WorkflowPhase } from '../modes/types.js'

/**
 * Render run progress to stderr while a workflow executes.
 *
 * The engine has always emitted lifecycle events: route, phase boundaries,
 * each tool call, verification. No CLI path subscribed to the bus, so every
 * emission went nowhere. A long run produced no output until it finished,
 * which left an operator unable to tell a working run from a hung one.
 *
 * Coverage goes to stderr so stdout stays a clean machine-readable result:
 * `--json` output and piped consumers keep the document they had. Nothing here
 * changes control flow, and a renderer that throws must not fail the run, so
 * each emission runs inside a guard.
 */
export interface ProgressRenderOptions {
  stream?: NodeJS.WriteStream
  /** Whether the caller asked for a quiet run. */
  quiet?: boolean
}

const PHASE_LABELS: Record<WorkflowPhase, string> = {
  route: 'routing',
  plan: 'planning',
  advise: 'advising',
  execute: 'executing',
  orchestrate: 'orchestrating',
  verify: 'verifying',
} as Record<WorkflowPhase, string>

function phaseLabel(phase: WorkflowPhase): string {
  return PHASE_LABELS[phase] ?? String(phase)
}

/** One line that names the tool and enough of its input to recognise the call. */
export function describeToolCall(tool: string, input: unknown): string {
  if (input === null || input === undefined) return tool
  let detail: string
  if (typeof input === 'string') {
    detail = input
  } else if (typeof input === 'object') {
    const record = input as Record<string, unknown>
    const primary = record.command ?? record.path ?? record.pattern ?? record.query ?? record.file
    detail = typeof primary === 'string' ? primary : JSON.stringify(record)
  } else {
    detail = String(input)
  }
  const single = detail.replace(/\s+/g, ' ').trim()
  const bounded = single.length > 120 ? `${single.slice(0, 117)}...` : single
  return bounded ? `${tool}: ${bounded}` : tool
}

/**
 * Subscribe a renderer to the engine's lifecycle events.
 *
 * Returns the bus so the caller can pass it into the runner, plus a `dispose`
 * that detaches the listeners. Disposing matters: the process installs SIGINT
 * handlers and a long run should not leave listeners behind.
 */
export function renderProgress(options: ProgressRenderOptions = {}): {
  eventBus: EventBus
  dispose: () => void
} {
  const stream = options.stream ?? process.stderr
  const eventBus = new EventBus()
  const write = (line: string): void => {
    if (options.quiet) return
    try {
      stream.write(`${line}\n`)
    } catch {
      // A closed or broken stderr must not abort the workflow.
    }
  }

  eventBus.on('route:complete', ({ result }) => {
    write(`  → ${result.config.name} (${result.reason})`)
  })
  eventBus.on('phase:start', ({ phase }) => {
    write(`  · ${phaseLabel(phase)}`)
  })
  eventBus.on('tool:start', ({ tool, input }) => {
    write(`    ⚙ ${describeToolCall(tool, input)}`)
  })
  eventBus.on('tool:complete', ({ tool, success }) => {
    if (!success) write(`    ✗ ${tool} failed`)
  })
  eventBus.on('verification:complete', ({ result }) => {
    const failed = result.checks.filter(check => !check.passed)
    if (failed.length === 0) {
      write(`    ✓ verification passed (${result.checks.length} check(s))`)
      return
    }
    write(`    ✗ verification failed (${failed.length} of ${result.checks.length})`)
    for (const check of failed) write(`      - ${check.name}: ${check.detail}`)
  })
  eventBus.on('audit:error', ({ action }) => {
    write(`    ! audit trail error while recording ${action}`)
  })

  const dispose = (): void => {
    eventBus.removeAllListeners()
  }
  return { eventBus, dispose }
}
