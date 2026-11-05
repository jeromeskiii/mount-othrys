import type { Skill, SkillMatch } from './types.js'

export class SkillRegistry {
  private skills: Map<string, Skill> = new Map()

  constructor(skills: Skill[] = []) {
    for (const skill of skills) {
      this.register(skill)
    }
  }

  register(skill: Skill): void {
    this.skills.set(skill.metadata.name.toLowerCase(), skill)
  }

  get(name: string): Skill | undefined {
    return this.skills.get(name.toLowerCase())
  }

  list(): Skill[] {
    return [...this.skills.values()]
  }

  findMatching(prompt: string): SkillMatch[] {
    const loweredPrompt = prompt.toLowerCase()
    const matches: SkillMatch[] = []

    for (const skill of this.skills.values()) {
      let matchedTrigger: string | undefined
      let score = 0

      // 1. Direct trigger keyword match
      for (const trigger of skill.metadata.triggers) {
        if (trigger && loweredPrompt.includes(trigger)) {
          score += 10
          if (!matchedTrigger) matchedTrigger = trigger
        }
      }

      // 2. Name match (exact, normalized, or tokenized words)
      const name = skill.metadata.name.toLowerCase()
      const normalizedName = name.replace(/[-_]/g, ' ')
      if (loweredPrompt.includes(name) || loweredPrompt.includes(normalizedName)) {
        score += 8
        if (!matchedTrigger) matchedTrigger = skill.metadata.name
      } else {
        const nameTokens = name.split(/[-_]/).filter(t => t.length > 2)
        if (nameTokens.length > 1 && nameTokens.every(t => loweredPrompt.includes(t))) {
          score += 6
          if (!matchedTrigger) matchedTrigger = skill.metadata.name
        }
      }

      // 3. Significant description words match
      const descTokens = skill.metadata.description
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(t => t.length > 4)
      for (const token of descTokens) {
        if (loweredPrompt.includes(token)) {
          score += 1
        }
      }

      if (score >= 5) {
        matches.push({ skill, score, matchedTrigger })
      }
    }

    return matches.sort((a, b) => b.score - a.score)
  }

  formatPromptInstructions(matches: SkillMatch[]): string {
    if (matches.length === 0) return ''
    const blocks: string[] = []
    for (const match of matches) {
      const toolsPart =
        match.skill.metadata.allowedTools.length > 0
          ? `**Allowed Tools:** ${match.skill.metadata.allowedTools.join(', ')}\n\n`
          : '\n'
      blocks.push(
        `### Domain Skill: ${match.skill.metadata.name}\n` +
          `**Description:** ${match.skill.metadata.description}\n` +
          toolsPart +
          match.skill.instructions,
      )
    }
    return `## Active Domain Skills\n\n${blocks.join('\n\n---\n\n')}`
  }
}
