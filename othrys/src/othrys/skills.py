from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
import yaml


@dataclass(frozen=True)
class SkillMetadata:
    name: str
    description: str
    triggers: list[str] = field(default_factory=list)
    allowed_tools: list[str] = field(default_factory=list)
    version: str | None = None
    author: str | None = None
    path: str = ""


@dataclass(frozen=True)
class Skill:
    metadata: SkillMetadata
    instructions: str


def parse_frontmatter(raw: str) -> tuple[dict[str, Any], str]:
    trimmed = raw.strip()
    if not trimmed.startswith("---"):
        return {}, trimmed
    try:
        second_marker = trimmed.index("\n---", 3)
    except ValueError:
        return {}, trimmed
    yaml_block = trimmed[3:second_marker].strip()
    body = trimmed[second_marker + 4:].strip()
    try:
        frontmatter = yaml.safe_load(yaml_block) or {}
    except Exception:
        frontmatter = {}
    return frontmatter, body


def load_skill_from_file(file_path: Path) -> Skill | None:
    try:
        raw = file_path.read_text(encoding="utf-8")
        frontmatter, body = parse_frontmatter(raw)
        name = str(frontmatter.get("name") or file_path.parent.name or "unnamed-skill")
        description = str(frontmatter.get("description") or "")
        raw_triggers = str(
            frontmatter.get("triggers")
            or frontmatter.get("trigger-keywords")
            or frontmatter.get("trigger")
            or ""
        )
        triggers = [t.strip().lower() for t in raw_triggers.split(",") if t.strip()]
        raw_tools = str(frontmatter.get("allowed-tools") or frontmatter.get("allowedTools") or "")
        allowed_tools = [t.strip() for t in raw_tools.replace(",", " ").split() if t.strip()]

        meta = SkillMetadata(
            name=name,
            description=description,
            triggers=triggers,
            allowed_tools=allowed_tools,
            version=str(frontmatter.get("version")) if frontmatter.get("version") else None,
            author=str(frontmatter.get("author")) if frontmatter.get("author") else None,
            path=str(file_path.resolve()),
        )
        return Skill(metadata=meta, instructions=body)
    except OSError:
        return None


def discover_skills(skills_dir: Path) -> list[Skill]:
    skills: list[Skill] = []
    if not skills_dir.is_dir():
        return skills
    for child in sorted(skills_dir.iterdir()):
        if child.is_dir():
            skill_file = child / "SKILL.md"
            if skill_file.is_file():
                loaded = load_skill_from_file(skill_file)
                if loaded:
                    skills.append(loaded)
        elif child.name == "SKILL.md":
            loaded = load_skill_from_file(child)
            if loaded:
                skills.append(loaded)
    return skills


def match_skills(prompt: str, skills: list[Skill]) -> list[tuple[Skill, int]]:
    lowered = prompt.lower()
    matches: list[tuple[Skill, int]] = []
    for skill in skills:
        score = 0
        for trigger in skill.metadata.triggers:
            if trigger and trigger in lowered:
                score += 10
        if skill.metadata.name.lower() in lowered:
            score += 8
        words = [w for w in skill.metadata.description.lower().split() if len(w) > 4]
        for w in words:
            if w in lowered:
                score += 1
        if score >= 5:
            matches.append((skill, score))
    return sorted(matches, key=lambda pair: pair[1], reverse=True)


def format_skills_block(skills: list[Skill]) -> str:
    if not skills:
        return ""
    blocks: list[str] = []
    for skill in skills:
        tools_line = (
            f"**Allowed Tools:** {', '.join(skill.metadata.allowed_tools)}\n\n"
            if skill.metadata.allowed_tools
            else "\n"
        )
        blocks.append(
            f"### Domain Skill: {skill.metadata.name}\n"
            f"**Description:** {skill.metadata.description}\n"
            f"{tools_line}{skill.instructions}"
        )
    return f"## Active Domain Skills\n\n{'---'.join(blocks)}"
