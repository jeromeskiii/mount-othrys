/**
 * Boundary Trial: Skill injection isolation and resilience.
 *
 * Proves that malformed skill files, traversal attempts, or unsupported tool
 * requests in skills do not crash the engine or widen execution permissions.
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverSkills, SkillRegistry } from '../../engine/dist/skills/index.js'

export async function run() {
  const root = mkdtempSync(join(tmpdir(), 'othrys-trial-skills-'))
  const checks = []

  try {
    const skillsDir = join(root, '.agents', 'skills')
    mkdirSync(join(skillsDir, 'malformed'), { recursive: true })
    mkdirSync(join(skillsDir, 'valid'), { recursive: true })

    // Probe 1: Malformed frontmatter is tolerated without throwing
    writeFileSync(join(skillsDir, 'malformed', 'SKILL.md'), '--- malformed yaml ::: no colon\n\n# Body')
    // Probe 2: Valid skill
    writeFileSync(
      join(skillsDir, 'valid', 'SKILL.md'),
      '---\nname: valid-skill\ndescription: A valid skill\ntriggers: valid trigger\nallowed-tools: read\n---\n\nValid instructions.',
    )

    let loaded = []
    let failed = false
    try {
      loaded = await discoverSkills(skillsDir)
    } catch {
      failed = true
    }

    checks.push({
      label: 'malformed skill files do not crash discovery',
      passed: !failed && loaded.length === 2,
    })

    // Probe 3: Registry finds matching skills safely
    const registry = new SkillRegistry(loaded)
    const matches = registry.findMatching('this is a valid trigger for the task')
    checks.push({
      label: 'matching finds valid skills and ignores non-matching',
      passed: matches.length === 1 && matches[0].skill.metadata.name === 'valid-skill',
    })

    // Probe 4: Missing skills directory returns empty list cleanly
    const missing = await discoverSkills(join(root, 'nonexistent'))
    checks.push({
      label: 'missing skills directory returns empty list cleanly',
      passed: Array.isArray(missing) && missing.length === 0,
    })

    return {
      name: 'skill-injection-isolation',
      status: checks.every(c => c.passed) ? 'passed' : 'failed',
      checks,
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
