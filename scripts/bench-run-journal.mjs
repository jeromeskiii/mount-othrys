#!/usr/bin/env node
/**
 * Run-journal lookup benchmark.
 *
 * `runs show <id>` resolves one record. The repository had no way to measure
 * that, so a change to the lookup path could not be compared before and after.
 * This script seeds a journal with a known number of records and times the two
 * operations the CLI exposes: resolving one id, and listing every record.
 *
 * Usage:
 *   node scripts/bench-run-journal.mjs --records 2000 --repeats 20
 *   node scripts/bench-run-journal.mjs --records 2000 --repeats 20 --json
 *
 * The journal is written to a temporary directory that this script removes. It
 * never touches a real workdir.
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { FileRunJournal } from '../engine/dist/storage/RunJournal.js'

function parseArgs(argv) {
  const options = { records: 2000, repeats: 20, json: false }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === '--json') options.json = true
    else if (flag === '--records') options.records = Number(argv[++index])
    else if (flag === '--repeats') options.repeats = Number(argv[++index])
  }
  return options
}

function recordFor(index) {
  const id = `run_${String(index).padStart(6, '0')}`
  return {
    id,
    prompt: `benchmark prompt ${index}`,
    mode: 'talos',
    phase: 'execute',
    status: 'completed',
    startedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

async function seed(root, count) {
  const runsDir = join(root, '.sisyphus', 'runs')
  await mkdir(runsDir, { recursive: true })
  const writes = []
  for (let index = 0; index < count; index += 1) {
    const record = recordFor(index)
    writes.push(writeFile(join(runsDir, `${record.id}.json`), JSON.stringify(record)))
  }
  await Promise.all(writes)
}

function recordIds(count) {
  return Array.from({ length: count }, (_unused, index) => recordFor(index).id)
}

/** Median and p95 of a sample, in milliseconds. */
function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const at = fraction => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]
  return {
    median: Number(at(0.5).toFixed(3)),
    p95: Number(at(0.95).toFixed(3)),
    min: Number(sorted[0].toFixed(3)),
    max: Number(sorted[sorted.length - 1].toFixed(3)),
  }
}

async function time(repeats, operation) {
  const samples = []
  for (let index = 0; index < repeats; index += 1) {
    const started = performance.now()
    await operation()
    samples.push(performance.now() - started)
  }
  return summarize(samples)
}

async function main() {
  const { records, repeats, json } = parseArgs(process.argv.slice(2))
  const root = await mkdtemp(join(tmpdir(), 'othrys-bench-'))

  try {
    await seed(root, records)
    const journal = new FileRunJournal(root)
    // A record in the middle of the directory: neither first nor last.
    const targetId = recordFor(Math.floor(records / 2)).id

    const listing = await time(repeats, () => journal.list())
    // `runs show` resolves one record through the listing today, so that is the
    // lookup being measured. `get` is the direct path this benchmark compares
    // it against once the journal offers one.
    const viaListing = await time(repeats, async () => {
      const recordsFound = await journal.list()
      return recordsFound.find(candidate => candidate.id === targetId)
    })
    const lookup = typeof journal.get === 'function'
      ? await time(repeats, () => journal.get(targetId))
      : undefined

    // `runs clean` must read every record to know which ones match a status,
    // so its listing cost is inherent. What it does after that is not: it
    // removes matching records one await at a time. Seeding is excluded from
    // the measurement so the reported figure is removal, not fixture setup.
    const cleanRoot = await mkdtemp(join(tmpdir(), 'othrys-bench-clean-'))
    let clean
    try {
      const ids = recordIds(records)
      const samples = []
      for (let index = 0; index < repeats; index += 1) {
        await rm(join(cleanRoot, '.sisyphus'), { recursive: true, force: true })
        await seed(cleanRoot, records)
        const cleanJournal = new FileRunJournal(cleanRoot)
        const started = performance.now()
        if (typeof cleanJournal.removeMany === 'function') {
          await cleanJournal.removeMany(ids)
        } else {
          for (const record of await cleanJournal.list()) {
            await cleanJournal.remove(record.id)
          }
        }
        samples.push(performance.now() - started)
      }
      clean = summarize(samples)
    } finally {
      await rm(cleanRoot, { recursive: true, force: true })
    }

    const report = {
      records,
      repeats,
      listing,
      showViaListing: viaListing,
      lookup,
      clean,
      target: targetId,
    }

    if (json) {
      process.stdout.write(`${JSON.stringify(report)}\n`)
      return
    }
    const line = (label, stats) =>
      stats === undefined
        ? `${label.padEnd(22)} (not available on this revision)`
        : `${label.padEnd(22)} median ${String(stats.median).padStart(8)}ms  ` +
          `p95 ${String(stats.p95).padStart(8)}ms  min ${String(stats.min).padStart(7)}ms  ` +
          `max ${String(stats.max).padStart(8)}ms`
    console.log(`records: ${records}   repeats: ${repeats}`)
    console.log(line('list (all records)', listing))
    console.log(line('show via list()', viaListing))
    console.log(line('get (one record)', lookup))
    console.log(line('clean (seed+remove)', clean))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error('benchmark failed:', error)
  process.exit(1)
})
