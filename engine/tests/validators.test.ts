import { describe, expect, it } from 'vitest'
import {
  formatValidationError,
  validateVerificationResult,
  validateWorkflowResult,
} from '../src/validation/validators'

describe('validation contracts', () => {
  it('accepts a review-required workflow outcome as a terminal status', () => {
    expect(validateWorkflowResult({
      mode: 'talos',
      phase: 'execute',
      output: 'possible answer',
      metadata: {},
      status: 'needs_review',
      verification: { passed: false, checks: [] },
    }).status).toBe('needs_review')
  })

  it('keeps accepting legacy verification records without provenance', () => {
    expect(validateVerificationResult({
      passed: true,
      checks: [{ name: 'legacy', passed: true, detail: 'ok' }],
    })).toEqual({
      passed: true,
      checks: [{ name: 'legacy', passed: true, detail: 'ok' }],
    })
  })

  it('formats Zod v4 validation issues with their field path', () => {
    let error: unknown
    try {
      validateVerificationResult({ passed: true, checks: [{ name: 1, passed: true, detail: 'ok' }] })
    } catch (caught) {
      error = caught
    }

    expect(formatValidationError(error)).toContain('checks.0.name:')
  })
})
