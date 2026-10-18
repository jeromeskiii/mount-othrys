#!/usr/bin/env node
/**
 * Emit the TypeScript loader's view of the routing table in canonical form.
 *
 * Paired with `scripts/routing-parity.py`. Both sides parse the same
 * `routing.table.json` into their own types, so nothing in the build caught the
 * two drifting apart. This is the TypeScript half of that comparison; see
 * `scripts/check-routing-parity.sh` for the diff.
 *
 * Only structural fields and routing decisions are emitted. The human-readable
 * `reason` string is deliberately excluded: it is prose, and a wording change
 * must not fail the gate.
 */

import { writeFileSync } from 'node:fs'
import {
  loadRoutingTable,
  matchRoutingRule,
  routingExamples,
} from '../dist/routing/table.js'

const { entries } = loadRoutingTable()

const canonical = {
  entries: entries.map(e => ({
    id: e.id,
    titan: e.titan,
    weight: e.weight,
    patterns: e.patterns.map(p => ({ source: p.source, flags: p.flags })),
  })),
  decisions: routingExamples().map(({ message }) => {
    const match = matchRoutingRule(message)
    return {
      message,
      titan: match?.titan ?? null,
      entryId: match?.entryId ?? null,
      weight: match?.weight ?? null,
      pattern: match?.pattern ?? null,
    }
  }),
}

/** Recursively key-sorted JSON, matching Python's `json.dump(sort_keys=True)`. */
function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`
  }
  if (value && typeof value === 'object') {
    const body = Object.keys(value)
      .sort()
      .map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')
    return `{${body}}`
  }
  return JSON.stringify(value)
}

writeFileSync(process.argv[2], `${canonicalJson(canonical)}\n`)