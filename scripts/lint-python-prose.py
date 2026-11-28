#!/usr/bin/env python3
"""Lint the prose the Python packages carry.

The stop-slop rulebook judges sentences, and the packages are mostly code:
`finally` is a keyword that a prose linter reads as an adverb, and a dict
literal reads as a staccato sentence. Linting the source directly therefore
reports the syntax, not the writing.

This script hands the linter the prose and nothing else. For each source file
it renders one line per source line: comments, docstrings and string literals
become prose, and everything else becomes a blank line. The line count is
preserved, so a finding points at the exact source line it belongs to.

Usage: python3 scripts/lint-python-prose.py <linter.py> <package-dir>...
"""
from __future__ import annotations

import io
import os
import subprocess
import sys
import tempfile
import tokenize
from pathlib import Path

PROSE_SUFFIXES = {".md", ".markdown", ".txt"}


def reads_like_prose(content: str) -> bool:
    """A string literal is prose when it reads like a phrase rather than a token."""
    return " " in content and any(character.isalpha() for character in content)


def reads_like_sentence(content: str) -> bool:
    """A string literal is a sentence when it ends the way a sentence ends."""
    stripped = content.strip()
    return bool(stripped) and stripped[-1] in ".!?"


def docstring_lines(text: str) -> list[str]:
    """The body of a triple-quoted string, one entry per line."""
    if text.startswith(('"""', "'''")):
        return text[3:-3].split("\n")
    return [text[1:-1]]


def render(source: str) -> list[str]:
    """Render a Python file as prose, keeping one line per source line."""
    lines = source.split("\n")
    out = [""] * len(lines)
    try:
        tokens = list(tokenize.generate_tokens(io.StringIO(source).readline))
    except (tokenize.TokenError, IndentationError, SyntaxError):
        return out

    # A line that holds several prose fragments is a collection rather than a
    # sentence: a list of trigger phrases would read as prose the author never
    # wrote. A line that holds one prose literal beside some tokens, such as
    # `description="..."` next to `prog="atlas"`, still reads as the sentence it
    # is, and so does a line whose literal ends a sentence.
    prose_per_line: dict[int, list[tuple[str, bool]]] = {}
    for token in tokens:
        if token.type != tokenize.STRING:
            continue
        content = docstring_lines(token.string)
        if not any(reads_like_prose(part.strip()) for part in content):
            continue
        prose_per_line.setdefault(token.start[0], []).append(
            (token.string, reads_like_sentence(content[-1] if content else ""))
        )

    for token in tokens:
        row = token.start[0] - 1
        if token.type == tokenize.COMMENT:
            out[row] = token.string.lstrip("#").strip()
        elif token.type == tokenize.STRING:
            candidates = prose_per_line.get(token.start[0], [])
            if len(candidates) > 1 and not any(is_sentence for _, is_sentence in candidates):
                continue
            body = docstring_lines(token.string)
            for offset, content in enumerate(body):
                index = row + offset
                if index >= len(out):
                    break
                stripped = content.strip()
                if stripped and reads_like_prose(stripped):
                    out[index] = stripped
    return out


def collect_sources(roots: list[Path]) -> list[Path]:
    found: list[Path] = []
    for root in roots:
        if root.is_file():
            if not root.name.startswith("._"):
                found.append(root)
            continue
        for path in sorted(root.rglob("*.py")):
            if (
                path.name.startswith("._")
                or ".venv" in path.parts
                or "__pycache__" in path.parts
            ):
                continue
            found.append(path)
    return found


def scratch_name(path: Path, common_root: Path) -> str:
    """A path inside the scratch directory, relative to the common root.

    An absolute path joined onto the scratch root would discard the prefix
    and write the rendering back over the source tree. Mirroring the
    repository-relative path also means the finding can be reported against
    the source path by replacing the scratch prefix.
    """
    try:
        return str(path.relative_to(common_root))
    except ValueError:
        return path.name


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print("usage: lint-python-prose.py <linter.py> <package-dir>...", file=sys.stderr)
        return 2

    linter = Path(argv[1]).resolve()
    roots = [Path(arg).resolve() for arg in argv[2:]]
    sources = collect_sources(roots)
    common_root = Path(os.path.commonpath([str(root) for root in roots]))

    with tempfile.TemporaryDirectory(prefix="othrys-python-prose-") as scratch:
        scratch_root = Path(scratch)
        for path in sources:
            rendered = render(path.read_text(encoding="utf-8"))
            # The linter walks prose suffixes when it scans a directory, so the
            # rendering carries one. The suffix is stripped again on the way out.
            target = scratch_root / f"{scratch_name(path, common_root)}.md"
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("\n".join(rendered), encoding="utf-8")

        try:
            completed = subprocess.run(
                [sys.executable, str(linter), str(scratch_root)],
                capture_output=True,
                text=True,
                check=False,
            )
            output = completed.stdout
        except OSError as error:
            print(f"lint-python-prose.py: {error}", file=sys.stderr)
            return 2

        reported = [
            line.replace(f"{scratch_root}/", f"{common_root}/").replace(".py.md:", ".py:")
            for line in output.splitlines()
            if line.strip()
        ]
        for line in reported:
            print(line)
        if completed.returncode != 0 or reported:
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
