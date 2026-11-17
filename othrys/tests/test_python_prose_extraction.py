"""The Python prose extractor.

A prose linter reads Python as prose, so `finally` comes back as an adverb and
a list of trigger phrases comes back as a staccato sentence. The extractor
renders the prose of a source file and blanks the code, keeping the line
numbers so a finding points at the line it belongs to.
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "lint-python-prose.py"
_spec = importlib.util.spec_from_file_location("lint_python_prose", _SCRIPT)
assert _spec is not None and _spec.loader is not None
_module = importlib.util.module_from_spec(_spec)
sys.modules["lint_python_prose"] = _module
_spec.loader.exec_module(_module)
render = _module.render


def test_it_keeps_one_rendered_line_per_source_line() -> None:
    source = "import os\n\n# A comment.\nx = 1\n"
    rendered = render(source)

    assert len(rendered) == len(source.split("\n"))


def test_it_renders_a_comment_as_prose() -> None:
    rendered = render("# The worker reads its scope from the registry.\n")

    assert rendered[0] == "The worker reads its scope from the registry."


def test_it_renders_a_docstring_as_prose() -> None:
    source = '"""The chain breaks when somebody edits an entry."""\n'
    rendered = render(source)

    assert rendered[0] == "The chain breaks when somebody edits an entry."


def test_it_blanks_code() -> None:
    source = "def go():\n    return 1\n"
    rendered = render(source)

    assert all(line == "" for line in rendered)


def test_it_blanks_a_keyword_that_a_prose_linter_would_read_as_an_adverb() -> None:
    rendered = render("try:\n    pass\nfinally:\n    pass\n")

    assert all(line == "" for line in rendered)


def test_it_renders_a_string_literal_that_reads_like_a_phrase() -> None:
    rendered = render('    reason="No specific signals: defaulting to open-ended",\n')

    assert rendered[0] == "No specific signals: defaulting to open-ended"


def test_it_blanks_a_string_literal_that_reads_like_a_token() -> None:
    rendered = render('    prog="atlas"\n')

    assert rendered[0] == ""


def test_it_renders_a_description_beside_a_token() -> None:
    """`prog="atlas"` is a token; the description beside it is prose."""
    source = '    p = argparse.ArgumentParser(prog="atlas", description="Atlas: plans in order")\n'
    rendered = render(source)

    assert rendered[0] == "Atlas: plans in order"


def test_it_skips_a_line_of_fragments() -> None:
    """A list of trigger phrases is a collection, not a sentence."""
    source = '    SIGNALS = [\n        "how does", "why does", "which file",\n    ]\n'
    rendered = render(source)

    assert rendered[1] == ""


def test_it_still_renders_a_complete_sentence_among_fragments() -> None:
    source = '    note = "Approved" if ok else "Revisions required: fix the plan."\n'
    rendered = render(source)

    assert "Revisions required: fix the plan." in rendered[0]
