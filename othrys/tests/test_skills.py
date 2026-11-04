from __future__ import annotations

from pathlib import Path
from othrys.skills import (
    discover_skills,
    format_skills_block,
    load_skill_from_file,
    match_skills,
    parse_frontmatter,
)


def test_parse_frontmatter_handles_yaml_and_markdown():
    text = """---
name: test-skill
description: Detects bugs
triggers: bug, error, fault
allowed-tools: read, grep
---

# Instructions
Check the code carefully."""
    frontmatter, body = parse_frontmatter(text)
    assert frontmatter["name"] == "test-skill"
    assert frontmatter["description"] == "Detects bugs"
    assert frontmatter["triggers"] == "bug, error, fault"
    assert frontmatter["allowed-tools"] == "read, grep"
    assert body == "# Instructions\nCheck the code carefully."


def test_load_and_match_skills(tmp_path: Path):
    s_dir = tmp_path / ".agents" / "skills" / "sec-review"
    s_dir.mkdir(parents=True)
    skill_file = s_dir / "SKILL.md"
    skill_file.write_text(
        """---
name: sec-review
description: Security review skill
triggers: check for idor, data leak
allowed-tools: read list_dir
---

Review the authorization rules.""",
        encoding="utf-8",
    )

    discovered = discover_skills(tmp_path / ".agents" / "skills")
    assert len(discovered) == 1
    assert discovered[0].metadata.name == "sec-review"
    assert discovered[0].metadata.triggers == ["check for idor", "data leak"]
    assert discovered[0].metadata.allowed_tools == ["read", "list_dir"]

    matches = match_skills("Please check for IDOR in the endpoint", discovered)
    assert len(matches) == 1
    assert matches[0][0].metadata.name == "sec-review"

    formatted = format_skills_block([m[0] for m in matches])
    assert "## Active Domain Skills" in formatted
    assert "sec-review" in formatted
    assert "Review the authorization rules." in formatted
