import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Skill } from './types.js'

export function parseFrontmatter(raw: string): { frontmatter: Record<string, string>; body: string } {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('---')) {
    return { frontmatter: {}, body: trimmed }
  }
  const secondMarker = trimmed.indexOf('\n---', 3)
  if (secondMarker === -1) {
    return { frontmatter: {}, body: trimmed }
  }
  const yamlBlock = trimmed.slice(3, secondMarker).trim()
  const body = trimmed.slice(secondMarker + 4).trim()
  const frontmatter: Record<string, string> = {}

  for (const line of yamlBlock.split('\n')) {
    const colonIndex = line.indexOf(':')
    if (colonIndex > 0) {
      const key = line.slice(0, colonIndex).trim()
      let value = line.slice(colonIndex + 1).trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      frontmatter[key] = value
    }
  }

  return { frontmatter, body }
}

export async function loadSkillFromFile(filePath: string): Promise<Skill | null> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const { frontmatter, body } = parseFrontmatter(raw)
    const name = frontmatter.name || filePath.split('/').slice(-2, -1)[0] || 'unnamed-skill'
    const description = frontmatter.description || ''
    const rawTriggers = frontmatter.triggers || frontmatter['trigger-keywords'] || frontmatter.trigger || ''
    const triggers = rawTriggers
      .split(',')
      .map(t => t.trim().toLowerCase())
      .filter(Boolean)
    const rawTools = frontmatter['allowed-tools'] || frontmatter.allowedTools || ''
    const allowedTools = rawTools
      .split(/[\s,]+/)
      .map(t => t.trim())
      .filter(Boolean)

    return {
      metadata: {
        name,
        description,
        triggers,
        allowedTools,
        version: frontmatter.version,
        author: frontmatter.author,
        path: filePath,
      },
      instructions: body,
    }
  } catch {
    return null
  }
}

export async function discoverSkills(skillsDir: string): Promise<Skill[]> {
  const skills: Skill[] = []
  try {
    const entries = await readdir(skillsDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const skillPath = join(skillsDir, entry.name, 'SKILL.md')
        const skill = await loadSkillFromFile(skillPath)
        if (skill) skills.push(skill)
      } else if (entry.name === 'SKILL.md') {
        const skill = await loadSkillFromFile(join(skillsDir, entry.name))
        if (skill) skills.push(skill)
      }
    }
  } catch {
    // Return empty list if directory does not exist
  }
  return skills
}
