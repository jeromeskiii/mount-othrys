#!/usr/bin/env node
/**
 * Whether this machine can enforce the sandbox at all.
 *
 * The isolation layer has two implementations: Seatbelt on macOS and
 * bubblewrap on Linux. A probe must therefore ask whether its sandbox is
 * present rather than whether the platform is macOS, otherwise the boundary
 * probes silently stop running on every Linux machine.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export function sandboxAvailability() {
  if (process.platform === 'darwin') {
    return existsSync('/usr/bin/sandbox-exec')
      ? { available: true, backend: 'seatbelt' }
      : { available: false, reason: 'macOS sandbox-exec is unavailable' }
  }
  if (process.platform === 'linux') {
    for (const dir of (process.env.PATH ?? '').split(':')) {
      if (dir && existsSync(join(dir, 'bwrap'))) {
        return { available: true, backend: 'bubblewrap' }
      }
    }
    return { available: false, reason: 'Linux isolation requires bwrap (bubblewrap) on PATH' }
  }
  return { available: false, reason: `no sandbox implementation for platform '${process.platform}'` }
}
