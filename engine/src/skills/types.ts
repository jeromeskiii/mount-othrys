export interface SkillMetadata {
  name: string
  description: string
  triggers: string[]
  allowedTools: string[]
  version?: string
  author?: string
  path: string
}

export interface Skill {
  metadata: SkillMetadata
  instructions: string
}

export interface SkillMatch {
  skill: Skill
  score: number
  matchedTrigger?: string
}
