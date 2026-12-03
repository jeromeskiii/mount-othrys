import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  parseFrontmatter,
  loadSkillFromFile,
  discoverSkills,
  SkillRegistry,
  TRUST_WORKDIR_SKILLS_ENV_VAR,
  workdirSkillsTrusted,
} from '../src/skills/index'

describe('Skills Module', () => {
  it('parses frontmatter and separates markdown instructions', () => {
    const raw = `---
name: sample-skill
description: A sample domain skill for testing
triggers: sample test, trigger keyword
allowed-tools: read, grep
---

# Instructions
Follow these steps carefully.`

    const { frontmatter, body } = parseFrontmatter(raw)
    expect(frontmatter.name).toBe('sample-skill')
    expect(frontmatter.description).toBe('A sample domain skill for testing')
    expect(frontmatter.triggers).toBe('sample test, trigger keyword')
    expect(frontmatter['allowed-tools']).toBe('read, grep')
    expect(body).toBe('# Instructions\nFollow these steps carefully.')
  })

  it('loads skill from file with normalized triggers and tools', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'othrys-skill-test-'))
    const skillPath = join(tempDir, 'SKILL.md')

    try {
      writeFileSync(
        skillPath,
        `---
name: test-skill
description: Unit testing skill
triggers: test trigger, unit test
allowed-tools: read grep list_dir
---

Perform unit testing.`,
      )

      const skill = await loadSkillFromFile(skillPath)
      expect(skill).not.toBeNull()
      expect(skill?.metadata.name).toBe('test-skill')
      expect(skill?.metadata.triggers).toEqual(['test trigger', 'unit test'])
      expect(skill?.metadata.allowedTools).toEqual(['read', 'grep', 'list_dir'])
      expect(skill?.instructions).toBe('Perform unit testing.')
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('discovers skills in nested directories', async () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'othrys-skills-dir-'))
    try {
      const s1 = join(baseDir, 'sec-skill')
      mkdirSync(s1, { recursive: true })
      writeFileSync(
        join(s1, 'SKILL.md'),
        `---
name: sec-skill
description: Security skill
triggers: security
---
Security instructions.`,
      )

      const s2 = join(baseDir, 'perf-skill')
      mkdirSync(s2, { recursive: true })
      writeFileSync(
        join(s2, 'SKILL.md'),
        `---
name: perf-skill
description: Performance skill
triggers: performance
---
Performance instructions.`,
      )

      const discovered = await discoverSkills(baseDir)
      expect(discovered).toHaveLength(2)
      expect(discovered.map(s => s.metadata.name).sort()).toEqual(['perf-skill', 'sec-skill'])
    } finally {
      rmSync(baseDir, { recursive: true, force: true })
    }
  })

  it('matches skills against user prompts and formats prompt instructions', () => {
    const registry = new SkillRegistry([
      {
        metadata: {
          name: 'idor-scanner',
          description: 'Detects cross tenant access bugs',
          triggers: ['check for idor', 'tenant leak'],
          allowedTools: ['read'],
          path: '/path/1',
        },
        instructions: 'Verify tenant scoping on every query.',
      },
      {
        metadata: {
          name: 'query-optimizer',
          description: 'Optimizes slow SQL queries',
          triggers: ['slow query', 'n+1'],
          allowedTools: ['read'],
          path: '/path/2',
        },
        instructions: 'Add database indexes.',
      },
    ])

    const matches = registry.findMatching('Please check for IDOR in the organizations endpoint')
    expect(matches).toHaveLength(1)
    expect(matches[0].skill.metadata.name).toBe('idor-scanner')
    expect(matches[0].matchedTrigger).toBe('check for idor')

    const formatted = registry.formatPromptInstructions(matches)
    expect(formatted).toContain('## Active Domain Skills')
    expect(formatted).toContain('### Domain Skill: idor-scanner')
    expect(formatted).toContain('Verify tenant scoping on every query.')
  })

  it('trusts workdir skills only on an explicit opt-in', () => {
    expect(workdirSkillsTrusted({})).toBe(false)
    expect(workdirSkillsTrusted({ [TRUST_WORKDIR_SKILLS_ENV_VAR]: '' })).toBe(false)
    expect(workdirSkillsTrusted({ [TRUST_WORKDIR_SKILLS_ENV_VAR]: '0' })).toBe(false)
    expect(workdirSkillsTrusted({ [TRUST_WORKDIR_SKILLS_ENV_VAR]: '1' })).toBe(true)
    expect(workdirSkillsTrusted({ [TRUST_WORKDIR_SKILLS_ENV_VAR]: 'true' })).toBe(true)
    expect(workdirSkillsTrusted({ [TRUST_WORKDIR_SKILLS_ENV_VAR]: 'YES' })).toBe(true)
  })
})
