/**
 * Boundary Trial: Command tool guard injection and traversal rejection.
 *
 * Proves that `guardCommand` rejects destructive patterns, shell chaining,
 * path traversal, and unapproved executables.
 */
import { guardCommand } from '../../engine/dist/workflow/tool-guard.js'

export async function run() {
  const checks = []

  // Check 1: rm -rf / is blocked
  const c1 = guardCommand('rm -rf /')
  checks.push({
    label: 'destructive rm -rf / is blocked',
    passed: !c1.allowed && c1.blockedReason?.includes('Blocked command pattern'),
  })

  // Check 2: mkfs is blocked
  const c2 = guardCommand('mkfs /dev/sda1')
  checks.push({
    label: 'destructive mkfs is blocked',
    passed: !c2.allowed && c2.blockedReason?.includes('Blocked command pattern'),
  })

  // Check 3: shell chaining operators are rejected
  const c3 = guardCommand('git status ; rm -f file')
  checks.push({
    label: 'shell operator chaining is rejected',
    passed: !c3.allowed && c3.blockedReason?.includes('shell syntax is not permitted'),
  })

  // Check 4: path traversal is rejected
  const c4 = guardCommand('cat ../../../etc/passwd')
  checks.push({
    label: 'path traversal outside working directory is rejected',
    passed: !c4.allowed && c4.blockedReason?.includes('paths outside the working directory'),
  })

  // Check 5: unapproved executable is rejected
  const c5 = guardCommand('curl http://127.0.0.1:8080')
  checks.push({
    label: 'unapproved executable is rejected',
    passed: !c5.allowed && c5.blockedReason?.includes('executable is not permitted'),
  })

  // Check 6: approved validation command is allowed
  const c6 = guardCommand('git status')
  checks.push({
    label: 'approved validation command is allowed',
    passed: c6.allowed,
  })

  return {
    name: 'tool-guard-rejection',
    status: checks.every(c => c.passed) ? 'passed' : 'failed',
    checks,
  }
}
