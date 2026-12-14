import { z } from 'zod'
import { TitanMode, TitanRole, WorkflowPhase } from '../modes/types.js'

export const TitanModeSchema = z.nativeEnum(TitanMode)
export const TitanRoleSchema = z.nativeEnum(TitanRole)
export const WorkflowPhaseSchema = z.nativeEnum(WorkflowPhase)

export const TitanConfigSchema = z.object({
  mode: TitanModeSchema,
  name: z.string().min(1),
  role: TitanRoleSchema,
  description: z.string().min(1),
  adapterType: z.enum(['python', 'native', 'llm']),
  pythonModule: z.string().optional(),
  pythonBinary: z.string().optional(),
  defaultSubcommand: z.string().min(1),
  triggers: z.array(z.instanceof(RegExp)),
  keywords: z.array(z.string()),
  systemPrompt: z.string().min(1),
  toolAccess: z.array(z.string()),
  toolBlocked: z.array(z.string()),
  writablePaths: z.array(z.string()),
  // D-3: the enforced allowlist. Validated against the canonical vocabulary so
  // a typo cannot widen the grant without a word, and `'*'` has no spelling.
  pythonTools: z
    .array(z.enum(['bash', 'read', 'write', 'edit', 'list_dir']))
    .min(1),
  requiresPlan: z.boolean(),
  requiresVerification: z.boolean(),
  model: z.string().optional(),
  temperature: z.number().min(0).max(2),
  thinkingBudget: z.number().int().positive(),
  maxTokens: z.number().int().positive(),
})

export const RouteResultSchema = z.object({
  mode: TitanModeSchema,
  reason: z.string(),
  config: TitanConfigSchema,
})

export const VerificationStatusSchema = z.enum(['passed', 'failed', 'blocked', 'skipped'])

export const VerificationCheckSchema = z.object({
  name: z.string(),
  passed: z.boolean(),
  status: VerificationStatusSchema.optional(),
  detail: z.string(),
})

export const VerificationProvenanceSchema = z.object({
  workdir: z.string(),
  gitRevision: z.discriminatedUnion('status', [
    z.object({ status: z.literal('available'), commit: z.string().regex(/^[0-9a-f]{40,64}$/i) }),
    z.object({ status: z.literal('unavailable'), reason: z.string() }),
  ]),
  workingTree: z.discriminatedUnion('status', [
    z.object({ status: z.enum(['clean', 'dirty']) }),
    z.object({ status: z.literal('unavailable'), reason: z.string() }),
  ]).optional(),
  capturedAt: z.string().datetime({ offset: true }),
  commands: z.array(z.object({
    name: z.string(),
    requested: z.string().nullable(),
    effective: z.array(z.string()).nullable(),
    reason: z.string().optional(),
  })),
  toolchain: z.array(z.object({
    tool: z.string(),
    source: z.enum(['command', 'target-config']).optional(),
    result: z.discriminatedUnion('status', [
      z.object({ status: z.literal('available'), version: z.string() }),
      z.object({ status: z.literal('unavailable'), reason: z.string() }),
    ]),
  })).optional(),
  lockfiles: z.array(z.discriminatedUnion('status', [
    z.object({
      name: z.string(),
      status: z.literal('captured'),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      sizeBytes: z.number().int().nonnegative(),
    }),
    z.object({ name: z.string(), status: z.literal('absent') }),
    z.object({ name: z.string(), status: z.literal('unavailable'), reason: z.string() }),
  ])).optional(),
})

export const VerificationResultSchema = z.object({
  passed: z.boolean(),
  checks: z.array(VerificationCheckSchema),
  provenance: VerificationProvenanceSchema.optional(),
})

export const WorkflowResultSchema = z.object({
  mode: TitanModeSchema,
  phase: WorkflowPhaseSchema,
  output: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  verification: VerificationResultSchema,
  status: z.enum(['completed', 'intermediate', 'needs_review', 'failed']),
})
