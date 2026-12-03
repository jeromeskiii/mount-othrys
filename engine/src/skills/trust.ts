/**
 * Whether the engine may load skills from the target workdir.
 *
 * A target's `SKILL.md` becomes part of the worker's system prompt, so the
 * engine treats it as untrusted input by default. The installation's own
 * fallback skills remain available; a caller opts into target skills for a
 * trusted workdir only.
 */
export const TRUST_WORKDIR_SKILLS_ENV_VAR = 'OTHRYS_TRUST_WORKDIR_SKILLS'

export function workdirSkillsTrusted(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env[TRUST_WORKDIR_SKILLS_ENV_VAR] ?? '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'yes'
}
