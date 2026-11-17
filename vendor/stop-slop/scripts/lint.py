#!/usr/bin/env python3
"""Executable form of the stop-slop rulebook.

The rules live in SKILL.md and references/. This module applies them to prose and
reports every match, so the rulebook stops being advice and starts being a check.

Every rule below records the reference heading that documents it. scripts/check-rules.py
uses those headings to prove two things: each rule still has backing prose, and each
Quick Check in SKILL.md has at least one rule behind it.

Conservative by design. A linter that cries wolf gets switched off, so a rule fires
only when the match is unambiguous. Rules the reference states as judgement calls rather
than patterns report at document level instead of guessing sentence by sentence.
"""

from __future__ import annotations

import argparse
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterator, Sequence

REPO_ROOT = Path(__file__).resolve().parents[1]

# ---------------------------------------------------------------------------
# Rule definitions
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Rule:
    """One check, plus the reference heading that documents it."""

    id: str
    title: str
    quick_check: str
    reference: str
    anchor: str
    kind: str  # "sentence" | "anywhere" | "document"
    patterns: tuple[str, ...] = ()
    message: str = ""


_QUICK_ADVERB = 'Any adverbs? Kill them.'
_QUICK_PASSIVE = 'Any passive voice? Find the actor, make them the subject.'
_QUICK_FALSE_AGENCY = 'Inanimate thing doing a human verb ("the decision emerges")? Name the person.'
_QUICK_WH = 'Sentence starts with a Wh- word? Restructure it.'
_QUICK_THROAT = 'Any "here\'s what/this/that" throat-clearing? Cut to the point.'
_QUICK_CONTRAST = 'Any "not X, it\'s Y" contrasts? State Y.'
_QUICK_LENGTH = 'Three consecutive sentences match length? Break one.'
_QUICK_PUNCHY = 'Paragraph ends with punchy one-liner? Vary it.'
_QUICK_EM_DASH = 'Em-dash anywhere? Remove it.'
_QUICK_VAGUE = 'Vague declarative ("The implications are significant")? Name the specific implication.'
_QUICK_NARRATOR = 'Narrator-from-a-distance ("Nobody designed this")? Put the reader in the scene.'
_QUICK_META = 'Meta-joiners ("The rest of this essay...")? Delete. Let the essay move.'
_QUICK_NEGATIVE_LISTING = 'Any "not X... not Y... a Z" build-up? State the point.'
_QUICK_FRAGMENT = 'Fragments stacked for drama ("X. And Y. And Z.")? Write complete sentences.'
_QUICK_SETUP = 'Any rhetorical setup ("What if...?", "Think about it")? Make the point.'
_QUICK_FORMULAIC = 'Formulaic frame ("By the time X, I was Y")? Start with the fact.'
_QUICK_SOFT_STARTER = 'Sentence starts with "So" or "Look,"? Start with content.'
_QUICK_THREE_ITEM = 'Three-item list of qualities ("fast, cheap, and reliable")? Use two.'
_QUICK_QUESTION = 'Question answered at once? Let it breathe or cut it.'
_QUICK_LAZY = 'Sweeping claim ("everyone always")? Name the specifics.'
_QUICK_HEDGING = 'Hedging dressed as reassurance ("Not always. Not perfectly.")? Cut it.'

RULES: tuple[Rule, ...] = (
    Rule(
        id="adverb",
        title="Adverb",
        quick_check=_QUICK_ADVERB,
        reference="references/phrases.md",
        anchor="## Adverbs",
        kind="custom",
        message="adverb",
    ),
    Rule(
        id="passive",
        title="Passive voice",
        quick_check=_QUICK_PASSIVE,
        reference="references/structures.md",
        anchor="## Passive Voice",
        kind="sentence",
        patterns=(
            r"\b(?:is|are|was|were|be|been|being)\s+"
            r"(?:\w+ed|known|given|made|done|seen|found|taken|held|kept|lost|met|paid|"
            r"put|read|run|said|sent|set|shown|sold|spent|spoken|stood|taught|thought|"
            r"told|written|won|brought|caught|chosen|drawn|driven|eaten|fallen|felt|fought|"
            r"frozen|hidden|ridden|risen|shaken|stolen|sworn|torn|worn|built|burnt|bought|"
            r"sung|sunk|swum|struck|spun|slid|shrunk)\b",
        ),
        message="passive construction",
    ),
    Rule(
        id="false-agency",
        title="False agency",
        quick_check=_QUICK_FALSE_AGENCY,
        reference="references/structures.md",
        anchor="## False Agency",
        kind="anywhere",
        patterns=(
            r"\b\w+ becomes a \w+\b",
            r"\bthe decision emerges\b",
            r"\bthe culture shifts\b",
            r"\bthe conversation moves toward\b",
            r"\bthe data tells us\b",
            r"\bthe market rewards\b",
            r"\ba bet lives or dies\b",
        ),
        message="inanimate subject doing a human verb",
    ),
    Rule(
        id="wh-opening",
        title="Wh- sentence opener",
        quick_check=_QUICK_WH,
        reference="references/structures.md",
        anchor="## Sentence Starters to Avoid",
        kind="sentence",
        patterns=(r"^(?:What|When|Where|Which|Who|Why|How)\b",),
        message="sentence opens with a Wh- word",
    ),
    Rule(
        id="throat-clearing",
        title="Throat-clearing opener",
        quick_check=_QUICK_THROAT,
        reference="references/phrases.md",
        anchor="## Throat-Clearing Openers",
        kind="sentence",
        patterns=(
            r"Here'?s the thing:",
            r"Here'?s (?:what|this|that|why)\b",
            r"Here'?s what I find interesting\b",
            r"Here'?s the problem though\b",
            r"The uncomfortable truth is\b",
            r"It turns out\b",
            r"The real \w+ is\b",
            r"Let me be clear\b",
            r"The truth is\b",
            r"I'?ll say it again:",
            r"I'?m going to be honest\b",
            r"Can we talk about\b",
        ),
        message="throat-clearing opener",
    ),
    Rule(
        id="binary-contrast",
        title="Binary contrast",
        quick_check=_QUICK_CONTRAST,
        reference="references/structures.md",
        anchor="## Binary Contrasts",
        kind="anywhere",
        patterns=(
            r"\b(?:isn'?t|is not|aren'?t|are not)\s+[^.,;]{1,60},\s*(?:it'?s|it is)\b",
            r"\bnot\s+[^.,;]{1,60},\s*(?:it'?s|it is)\b",
            r"\b(?:isn'?t|is not)\s+[^.]{1,60}\.\s*(?:It'?s|It is)\b",
            r"\bthe (?:answer|question|problem|issue|point)\s+(?:isn'?t|is not)\b",
            r"\bnot just\b[^.]{0,60}\bbut also\b",
            r"\bdoes(?:n'?t| not)\b[^.]{0,60}\bbut actually\b",
            r"\bnot because\b[^.]{1,60}\.\s*because\b",
            r"\bnot because\b[^.]{1,60}\bbut because\b",
            r"\b(?:isn'?t|is not) the problem\b",
            r"\bit feels like\b[^.]{1,60}\.\s*it'?s actually\b",
            r"\bthe question isn'?t\b",
            r"\bit'?s not this\b",
            r"\bstops being\b[^.]{1,50}\band starts being\b",
            r"\bis about\b[^.]{1,50}\bbut not\b",
        ),
        message="not-X-but-Y contrast",
    ),
    Rule(
        id="negative-listing",
        title="Negative listing",
        quick_check=_QUICK_NEGATIVE_LISTING,
        reference="references/structures.md",
        anchor="## Negative Listing",
        kind="custom",
        message="negative listing",
    ),
    Rule(
        id="dramatic-fragmentation",
        title="Dramatic fragmentation",
        quick_check=_QUICK_FRAGMENT,
        reference="references/structures.md",
        anchor="## Dramatic Fragmentation",
        kind="anywhere",
        patterns=(
            r"\bThat'?s it\.\s*That'?s the\b",
            r"\bThis unlocks something\b",
            r"\b[A-Z][a-z]+\.\s+And\s+[A-Za-z]+\.\s+And\s+[A-Za-z]+\.",
        ),
        message="dramatic fragmentation",
    ),
    Rule(
        id="rhetorical-setup",
        title="Rhetorical setup",
        quick_check=_QUICK_SETUP,
        reference="references/structures.md",
        anchor="## Rhetorical Setups",
        kind="anywhere",
        patterns=(
            r"\bWhat if\b[^?]{1,80}\?",
            r"\bHere'?s what I mean:",
            r"\bThink about it[:.]",
            r"\bAnd that'?s okay\.",
        ),
        message="rhetorical setup",
    ),
    Rule(
        id="formulaic-construction",
        title="Formulaic construction",
        quick_check=_QUICK_FORMULAIC,
        reference="references/structures.md",
        anchor="## Formulaic Constructions",
        kind="sentence",
        patterns=(
            r"\bBy the time\b[^.]{1,80}\bI was\b",
            r"\b\w+ that isn'?t\b",
        ),
        message="formulaic construction",
    ),
    Rule(
        id="soft-starter",
        title="So or Look opener",
        quick_check=_QUICK_SOFT_STARTER,
        reference="references/structures.md",
        anchor="## Sentence Starters to Avoid",
        kind="sentence",
        patterns=(
            r"^So\b",
            r"^Look,\s",
        ),
        message="sentence opens with a softener",
    ),
    Rule(
        id="three-item-list",
        title="Three-item list",
        quick_check=_QUICK_THREE_ITEM,
        reference="references/structures.md",
        anchor="## Rhythm Patterns",
        kind="custom",
        message="three-item list",
    ),
    Rule(
        id="question-answered",
        title="Question answered immediately",
        quick_check=_QUICK_QUESTION,
        reference="references/structures.md",
        anchor="## Rhythm Patterns",
        kind="custom",
        message="question answered at once",
    ),
    Rule(
        id="staccato-fragmentation",
        title="Staccato fragmentation",
        quick_check=_QUICK_FRAGMENT,
        reference="references/structures.md",
        anchor="## Rhythm Patterns",
        kind="custom",
        message="stacked short sentences",
    ),
    Rule(
        id="hedging-disguised",
        title="Hedging as reassurance",
        quick_check=_QUICK_HEDGING,
        reference="references/structures.md",
        anchor="## Rhythm Patterns",
        kind="anywhere",
        patterns=(
            r"\bnot always\b[^.]{0,20}\.\s*not (?:perfectly|quite)\b",
            r"\bnot always,? not\b",
        ),
        message="hedging disguised as reassurance",
    ),
    Rule(
        id="lazy-extreme",
        title="Lazy extreme",
        quick_check=_QUICK_LAZY,
        reference="references/structures.md",
        anchor="## Word Patterns",
        kind="custom",
        message="lazy extreme",
    ),
    Rule(
        id="sentence-length-match",
        title="Matching sentence lengths",
        quick_check=_QUICK_LENGTH,
        reference="references/structures.md",
        anchor="## Rhythm Patterns",
        kind="custom",
        message="three consecutive sentences of matching length",
    ),
    Rule(
        id="punchy-ending",
        title="Punchy paragraph endings",
        quick_check=_QUICK_PUNCHY,
        reference="references/structures.md",
        anchor="## Rhythm Patterns",
        kind="custom",
        message="paragraph ends with a punchy one-liner",
    ),
    Rule(
        id="em-dash",
        title="Em dash",
        quick_check=_QUICK_EM_DASH,
        reference="references/structures.md",
        anchor="## Rhythm Patterns",
        kind="anywhere",
        patterns=(r"—",),
        message="em dash",
    ),
    Rule(
        id="vague-declarative",
        title="Vague declarative",
        quick_check=_QUICK_VAGUE,
        reference="references/phrases.md",
        anchor="## Vague Declaratives",
        kind="sentence",
        patterns=(
            r"The reasons are structural",
            r"The implications are\b",
            r"This is the deepest problem",
            r"The stakes are high",
            r"The consequences are real",
        ),
        message="vague declarative",
    ),
    Rule(
        id="narrator-distance",
        title="Narrator-from-a-distance",
        quick_check=_QUICK_NARRATOR,
        reference="references/structures.md",
        anchor="## Narrator-from-a-Distance",
        kind="anywhere",
        patterns=(
            r"\bNobody designed\b",
            r"\bPeople tend to\b",
            r"\bThis happens because\b",
            r"\bThis is why\b",
            r"\bThis is how\b",
        ),
        message="narrator-from-a-distance",
    ),
    Rule(
        id="meta-commentary",
        title="Meta-commentary",
        quick_check=_QUICK_META,
        reference="references/phrases.md",
        anchor="## Meta-Commentary",
        kind="anywhere",
        patterns=(
            r"\bHint:\s",
            r"\b(?:Plot twist|Spoiler):\s",
            r"\bYou already know this, but\b",
            r"\bBut that'?s another post\b",
            r"\bis a feature, not a bug\b",
            r"\bDressed up as\b",
            r"\bThe rest of this (?:essay|post|article) explains\b",
            r"\bLet me walk you through\b",
            r"\bIn this section, we(?:'ll| will)\b",
            r"\bAs we'?ll see\b",
            r"\bI want to explore\b",
            r"\bfeature,? not a bug\b",
            r"\bnot a bug,? it'?s a feature\b",
        ),
        message="meta-commentary",
    ),
    Rule(
        id="emphasis-crutch",
        title="Emphasis crutch",
        quick_check=_QUICK_THROAT,
        reference="references/phrases.md",
        anchor="## Emphasis Crutches",
        kind="sentence",
        patterns=(
            r"^Full stop\.?$",
            r"^Period\.?$",
            r"\bLet that sink in\b",
            r"\bThis matters because\b",
            r"\bMake no mistake\b",
            r"\bHere'?s why that matters\b",
        ),
        message="emphasis crutch",
    ),
    Rule(
        id="filler-phrase",
        title="Filler phrase",
        quick_check=_QUICK_ADVERB,
        reference="references/phrases.md",
        anchor="## Adverbs",
        kind="anywhere",
        patterns=(
            r"\bAt its core\b",
            r"\bIn today'?s \w+",
            r"\bIt'?s worth noting\b",
            r"\bIt is important to note\b",
            r"\bIt'?s important to (?:note|remember|understand)\b",
            r"\bAt the end of the day\b",
            r"\bWhen it comes to\b",
            r"\bIn a world where\b",
            r"\bThe reality is\b",
        ),
        message="filler phrase",
    ),
    Rule(
        id="business-jargon",
        title="Business jargon",
        quick_check=_QUICK_ADVERB,
        reference="references/phrases.md",
        anchor="## Business Jargon",
        kind="anywhere",
        patterns=(
            r"\bNavigate (?:challenges?|complexity|uncertainty|growth|change)\b",
            r"\bUnpack (?:analysis|the analysis|findings|data)\b",
            r"\blean into\b",
            r"\bgame-?changer\b",
            r"\bdouble down\b",
            r"\bdeep dive\b",
            r"\btake a step back\b",
            r"\bmoving forward\b",
            r"\bcircle back\b",
            r"\bon the same page\b",
            r"\b(?:the |a |this |today'?s )?\w* ?landscape\b",
        ),
        message="business jargon",
    ),
    Rule(
        id="performative-emphasis",
        title="Performative emphasis",
        quick_check=_QUICK_THROAT,
        reference="references/phrases.md",
        anchor="## Performative Emphasis",
        kind="anywhere",
        patterns=(r"\bcreeps in\b", r"\bI promise\b"),
        message="performative emphasis",
    ),
    Rule(
        id="telling-not-showing",
        title="Telling instead of showing",
        quick_check=_QUICK_VAGUE,
        reference="references/phrases.md",
        anchor="## Telling Instead of Showing",
        kind="sentence",
        patterns=(
            r"\bThis is genuinely hard\b",
            r"\bThis is what \w+ actually looks like\b",
            r"\bactually matters\b",
        ),
        message="announces significance instead of showing it",
    ),
)

RULES_BY_ID: dict[str, Rule] = {rule.id: rule for rule in RULES}

# -ly words that are not adverbs. Keeping this list tight is what stops the adverb
# rule from flagging "only", "family", and "reply".
_NOT_ADVERB = frozenset(
    """
    only family reply apply supply multiply comply rely imply
    early likely unlikely friendly lovely daily weekly monthly yearly
    ugly silly holy italy july assembly anomaly melancholy monopoly
    rally ally bully belly jelly lily filly hilly chilly silly willy
    billy molly sally dally holly analogous analogy apology melody
    glossary semiconductor anthology
    """.split()
)

_WORD_RE = re.compile(r"[A-Za-z][A-Za-z'-]*")

# An -ly word. The exception list below removes the words that only look like
# adverbs.
_ADVERB_RE = re.compile(r"\b[A-Za-z]{3,}ly\b")

# "just" is an adverb the -ly sweep cannot see. The parser keeps obvious
# adjective uses such as "the just cause" out of the findings.
_JUST_RE = re.compile(r"\bjust\b", re.IGNORECASE)
_JUST_ARTICLE_RE = re.compile(r"\b(?:a|an|the)\s+$", re.IGNORECASE)
_JUST_COORDINATOR_RE = re.compile(r"^\s+(?:and|or)\b", re.IGNORECASE)

# A three-item list: "A, B, and C".
_TRIAD_RE = re.compile(r"\b([A-Za-z][\w'-]*),\s+([A-Za-z][\w'-]*),\s+and\s+([A-Za-z][\w'-]*)\b")

# Adjective endings. A triad whose three items all end this way is a list of
# qualities, which is the AI tell. A triad naming artifacts, like "a file,
# line, and column", is an ordinary enumeration.
_ADJECTIVE_ENDINGS = ("ous", "ive", "able", "ible", "ful", "less", "ic", "al", "ish", "y")

# Common quality adjectives that do not end in an adjective suffix.
_QUALITY_ADJECTIVES = frozenset(
    """
    fast slow quick rapid swift brief short long tall deep wide narrow broad
    clean clear plain simple pure fresh stale rough smooth sharp dull rich
    poor weak strong tough hard soft warm cold dry wet busy quiet loud safe
    secure stable strict modern classic generic common custom standard
    reliable flexible robust scalable efficient accurate precise consistent
    complete correct consistent concise compact elegant simple stable
    compelling appealing persuasive engaging vivid striking bold bright
    beautiful ugly pleasant cheerful friendly honest humble polite sincere
    lazy clever smart stupid naive bold brave calm eager keen proud
    cheap expensive costly free valuable useful useless helpful harmful
    good bad great terrible awful fine nicer worse best worst
    new old young fresh ancient modern future past
    big small tiny huge giant massive tiny
    good bad happy sad angry calm upset excited bored
    easy difficult simple complex plain fancy
    open closed shut locked unlocked
    """.split()
)


def _is_quality_adjective(word: str) -> bool:
    """True when a word reads as a quality rather than a thing.

    The triad rule targets "fast, cheap, and reliable". It must not fire on
    "a file, line, and column", which names real artifacts.
    """
    lowered = word.lower()
    if lowered in _QUALITY_ADJECTIVES:
        return True
    return lowered.endswith(_ADJECTIVE_ENDINGS)


def _is_just_adverb(sentence: str, match: re.Match[str]) -> bool:
    """Keep obvious adjective and coordinated adjective uses out of the adverb rule."""
    before = sentence[: match.start()]
    after = sentence[match.end() :]
    return not (_JUST_ARTICLE_RE.search(before) or _JUST_COORDINATOR_RE.match(after))


def _check_three_item_list(document: Document) -> list[Finding]:
    """A triad of parallel adjectives.

    The reference bans three-item lists, and the Quick Check asks for two items
    or one. A triad of qualities is the AI tell. A triad that names things is
    an ordinary enumeration, so the rule fires only when every item reads as a
    quality.
    """
    findings: list[Finding] = []
    for paragraph in document.paragraphs:
        spans = exempt_spans(paragraph.text)
        for match in _TRIAD_RE.finditer(paragraph.text):
            items = (match.group(1), match.group(2), match.group(3))
            if not all(_is_quality_adjective(item) for item in items):
                continue
            if _is_exempt(match.start(), spans):
                continue
            findings.append(
                Finding(
                    rule_id="three-item-list",
                    line=document.line_of(paragraph, match.start()),
                    column=document.column_of(paragraph, match.start()),
                    message="three-item list",
                    excerpt=_excerpt(match.group(0)),
                )
            )
    return findings

# Quoted and inline-code spans. A rulebook has to be able to name the patterns it
# bans, so a rule catalog quoting "Here's what I find interesting" is citing the
# phrase, not using it. Material inside double quotes or backticks is exempt.
# Unmatched quotes are ignored, so a stray quotation mark cannot silently
# exempt the rest of a document.
_QUOTED_RE = re.compile(r'"[^"\n]*"|`[^`\n]*`')

_ABBREVIATIONS = frozenset(
    """
    mr mrs ms dr prof sr jr st vs etc inc ltd co fig no vol approx cf al
    e.g i.e
    """.split()
)


# ---------------------------------------------------------------------------
# Document model
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Finding:
    rule_id: str
    line: int
    column: int
    message: str
    excerpt: str

    def format(self, path: str) -> str:
        return f"{path}:{self.line}:{self.column}: [{self.rule_id}] {self.message}: {self.excerpt}"


class ParseError(ValueError):
    """Raised when the input contains malformed parser control syntax."""


@dataclass
class Paragraph:
    text: str
    line: int
    # Character offset of each source line inside `text`.
    line_offsets: list[tuple[int, int]]  # (offset, 1-based line number)
    # 1-based source column of each stripped line's first character.
    line_columns: list[int]


@dataclass
class Document:
    path: Path
    paragraphs: list[Paragraph]
    lines: list[str]
    _sentence_cache: dict[int, list[tuple[str, int]]] = field(
        default_factory=dict,
        init=False,
        repr=False,
        compare=False,
    )

    def line_of(self, paragraph: Paragraph, offset: int) -> int:
        """The source line for a character offset inside a paragraph.

        Binary search over the line offsets. A linear scan here made linting
        quadratic in paragraph length, because every finding looks up its line.
        """
        if not paragraph.line_offsets:
            return paragraph.line
        low = 0
        high = len(paragraph.line_offsets) - 1
        found = 0
        while low <= high:
            middle = (low + high) // 2
            start, number = paragraph.line_offsets[middle]
            if offset >= start:
                found = middle
                low = middle + 1
            else:
                high = middle - 1
        return paragraph.line_offsets[found][1]

    def column_of(self, paragraph: Paragraph, offset: int) -> int:
        """The content-relative source column for an offset in a paragraph."""
        if not paragraph.line_offsets:
            return max(1, offset + 1)
        low = 0
        high = len(paragraph.line_offsets) - 1
        found = 0
        while low <= high:
            middle = (low + high) // 2
            start, _ = paragraph.line_offsets[middle]
            if offset >= start:
                found = middle
                low = middle + 1
            else:
                high = middle - 1
        start, _ = paragraph.line_offsets[found]
        return paragraph.line_columns[found] + offset - start

    def sentences_for(self, paragraph: Paragraph) -> list[tuple[str, int]]:
        """Return cached sentence boundaries for a parsed paragraph."""
        key = id(paragraph)
        if key not in self._sentence_cache:
            self._sentence_cache[key] = split_sentences(paragraph.text)
        return self._sentence_cache[key]


def exempt_spans(text: str) -> list[tuple[int, int]]:
    """Character ranges inside quotes or inline code, which rules do not apply to.

    A rule catalog has to name the patterns it bans. Quoting "Here's what I find
    interesting" cites the phrase; it does not use it. Treating quoted material as
    exempt keeps the rulebook able to describe itself.
    """
    return [(match.start(), match.end()) for match in _QUOTED_RE.finditer(text)]


def _is_exempt(offset: int, spans: list[tuple[int, int]]) -> bool:
    return any(start <= offset < end for start, end in spans)


def _is_fence(line: str) -> bool:
    return line.lstrip().startswith("```") or line.lstrip().startswith("~~~")


def _is_prose(line: str) -> bool:
    """Whether a line carries prose worth checking."""
    stripped = line.strip()
    if not stripped:
        return False
    if stripped.startswith("#"):
        return False
    if stripped.startswith("|"):
        return False
    if stripped.startswith("<!--"):
        return False
    if stripped.startswith("---"):
        return False
    if stripped.startswith("==="):
        return False
    if stripped.startswith("<"):
        # Raw HTML, such as an image tag. Its attributes are not prose.
        return False
    if re.match(r"^\[[^\]]+\]:", stripped):
        return False
    if re.match(r"^[-*_]{3,}$", stripped):
        return False
    return True


def _strip_markup(line: str) -> str:
    text = re.sub(r"^\s*(?:[-*+]|\d+\.)\s+", "", line)
    text = re.sub(r"^\s*>\s?", "", text)
    text = re.sub(r"^\s*[-*+]\s+\[[^\]]*\]\([^)]*\)\s*$", "", text)
    return text.strip()


def _is_list_item(line: str) -> bool:
    return bool(re.match(r"^\s*(?:[-*+]|\d+\.)\s+", line))


def _read_text(path: Path) -> str:
    """Read a file as text, tolerating anything that is not UTF-8.

    A linter that crashes on an unexpected byte is worse than one that skips
    the file. Undecodable bytes are replaced, so the linter still reports what
    it can read instead of failing the whole run.
    """
    return path.read_text(encoding="utf-8", errors="replace")


def parse_document(path: Path) -> Document:
    return parse_text(_read_text(path), path)


def split_sentences(text: str) -> list[tuple[str, int]]:
    """Split into sentences, returning (sentence, character offset).

    Deliberately simple. It avoids splitting after common abbreviations and after a
    single capital letter, which covers the cases a prose linter actually meets.

    A newline does not end a sentence. In Markdown a line break inside a
    paragraph is a soft wrap, so "one line.\nnext line." is one paragraph
    holding two sentences. Splitting on the newline would report a wrapped
    sentence as a fragment and break every rule that reasons about a paragraph.
    The line number of a match comes from its offset, so a wrapped sentence
    still reports the line it starts on.
    """
    sentences: list[tuple[str, int]] = []
    start = 0
    index = 0
    length = len(text)

    while index < length:
        char = text[index]
        if char in ".!?":
            end = index
            while end + 1 < length and text[end + 1] in ".!?\"'’)]}":
                end += 1
            lookahead = end + 1
            while lookahead < length and text[lookahead] in " \t\r\n":
                lookahead += 1
            at_end = lookahead >= length
            next_starts_sentence = not at_end and (
                text[lookahead].isupper() or text[lookahead].isdigit() or text[lookahead] in "\"'([“‘"
            )
            if at_end or next_starts_sentence:
                match = re.search(r"([A-Za-z.]+)$", text[start : index + 1])
                word = match.group(1).lower().rstrip(".") if match else ""
                abbreviated = word in _ABBREVIATIONS or (len(word) == 1 and word.isalpha())
                if not abbreviated:
                    sentences.append((text[start:lookahead], start))
                    start = lookahead
                    index = lookahead
                    continue
        index += 1

    if start < length:
        sentences.append((text[start:], start))
    return [(sentence, offset) for sentence, offset in sentences if sentence.strip()]


def _words(text: str) -> list[str]:
    return _WORD_RE.findall(text)


# ---------------------------------------------------------------------------
# Custom rules
# ---------------------------------------------------------------------------


def _check_sentence_length_match(document: Document) -> list[Finding]:
    """Three consecutive sentences whose lengths match.

    "Matching" means the three counts differ by at most two words, which is the
    difference a reader cannot hear. Sentences under four words are excluded so a
    pair of short lines does not create a false match.

    The check runs over a paragraph's sentences. A Markdown line break inside a
    paragraph is a soft wrap, so the sentences a reader hears are the
    paragraph's, not the file's lines.
    """
    findings: list[Finding] = []
    for paragraph in document.paragraphs:
        spans = exempt_spans(paragraph.text)
        sentences = document.sentences_for(paragraph)
        counts = [len(_words(sentence)) for sentence, _ in sentences]
        for index in range(2, len(sentences)):
            window_sentences = sentences[index - 2 : index + 1]
            if any(_is_exempt(offset, spans) for _, offset in window_sentences):
                continue
            window = counts[index - 2 : index + 1]
            if min(window) < 4:
                continue
            if max(window) - min(window) > 2:
                continue
            sentence, offset = sentences[index]
            line = document.line_of(paragraph, offset)
            findings.append(
                Finding(
                    rule_id="sentence-length-match",
                    line=line,
                    column=document.column_of(paragraph, offset),
                    message="three consecutive sentences of matching length",
                    excerpt=_excerpt(sentence),
                )
            )
    return findings


def _check_punchy_ending(document: Document) -> list[Finding]:
    """Paragraphs that all end on a punchy one-liner.

    The rule the reference states is "every paragraph ends punchily", which is a
    document-level habit rather than a per-paragraph defect. Flagging each short
    ending separately would punish a single good paragraph, so this fires only when
    the habit is systemic.
    """
    paragraphs = [p for p in document.paragraphs if len(_words(p.text)) >= 12]
    if len(paragraphs) < 3:
        return []

    punchy: list[Paragraph] = []
    for paragraph in paragraphs:
        sentences = document.sentences_for(paragraph)
        if not sentences:
            continue
        last, _ = sentences[-1]
        if len(_words(last)) <= 6:
            punchy.append(paragraph)

    if len(punchy) < 3 or len(punchy) / len(paragraphs) < 0.6:
        return []

    lines = sorted({p.line for p in punchy})
    return [
        Finding(
            rule_id="punchy-ending",
            line=lines[0],
            column=1,
            message=(
                "paragraph ends with a punchy one-liner "
                f"({len(punchy)} of {len(paragraphs)} paragraphs, lines {', '.join(map(str, lines))})"
            ),
            excerpt="",
        )
    ]


def _check_adverb(document: Document) -> list[Finding]:
    """Adverbs, which the reference bans outright.

    The check catches explicit offender words, ordinary uses of "just", and any
    other -ly word. The -ly sweep skips a fixed exception list, because "only",
    "family", and "reply" are not adverbs and flagging them would make the rule
    cry wolf.
    """
    findings: list[Finding] = []
    for paragraph in document.paragraphs:
        spans = exempt_spans(paragraph.text)
        for sentence, offset in document.sentences_for(paragraph):
            for match in _ADVERB_RE.finditer(sentence):
                word = match.group(0).lower()
                if word in _NOT_ADVERB:
                    continue
                if _is_exempt(offset + match.start(), spans):
                    continue
                line = document.line_of(paragraph, offset + match.start())
                findings.append(
                    Finding(
                        rule_id="adverb",
                        line=line,
                        column=document.column_of(paragraph, offset + match.start()),
                        message="adverb",
                        excerpt=_excerpt_at(sentence, match.start(), match.end()),
                    )
                )
            for match in _JUST_RE.finditer(sentence):
                if not _is_just_adverb(sentence, match):
                    continue
                if _is_exempt(offset + match.start(), spans):
                    continue
                line = document.line_of(paragraph, offset + match.start())
                findings.append(
                    Finding(
                        rule_id="adverb",
                        line=line,
                        column=document.column_of(paragraph, offset + match.start()),
                        message="adverb",
                        excerpt=_excerpt_at(sentence, match.start(), match.end()),
                    )
                )
    return findings


def _check_question_answered(document: Document) -> list[Finding]:
    """A question answered in the very next sentence.

    The rule asks a question and replies to it inside the same breath, which
    reads as a rhetorical flourish rather than a question the reader holds.
    """
    findings: list[Finding] = []
    for paragraph in document.paragraphs:
        spans = exempt_spans(paragraph.text)
        sentences = document.sentences_for(paragraph)
        for index in range(len(sentences) - 1):
            sentence, offset = sentences[index]
            following, following_offset = sentences[index + 1]
            if not sentence.rstrip().endswith("?"):
                continue
            if not following.lstrip().startswith(("Because", "Since", "Because of")):
                continue
            if _is_exempt(offset, spans) or _is_exempt(following_offset, spans):
                continue
            line = document.line_of(paragraph, offset)
            findings.append(
                Finding(
                    rule_id="question-answered",
                    line=line,
                    column=document.column_of(paragraph, offset),
                    message="question answered at once",
                    excerpt=_excerpt(sentence),
                )
            )
    return findings


def _check_staccato_fragmentation(document: Document) -> list[Finding]:
    """Three or more stacked short sentences.

    One short sentence lands. A run of them reads as manufactured drama, which
    is what the reference warns against.
    """
    findings: list[Finding] = []
    for paragraph in document.paragraphs:
        spans = exempt_spans(paragraph.text)
        sentences = document.sentences_for(paragraph)
        run: list[tuple[str, int]] = []

        def flush() -> None:
            if len(run) >= 3:
                sentence, offset = run[-1]
                findings.append(
                    Finding(
                        rule_id="staccato-fragmentation",
                        line=document.line_of(paragraph, offset),
                        column=document.column_of(paragraph, offset),
                        message="stacked short sentences",
                        excerpt=_excerpt(" ".join(s for s, _ in run)),
                    )
                )
            run.clear()

        for sentence, offset in sentences:
            if _is_exempt(offset, spans):
                flush()
                continue
            if len(_words(sentence)) <= 3:
                run.append((sentence, offset))
            else:
                flush()
        flush()
    return findings


def _check_negative_listing(document: Document) -> list[Finding]:
    """A build-up through negation.

    "Not a X. Not a Y. A Z." and "It wasn't X. It wasn't Y. It was Z." Both
    forms need two consecutive negative sentences, so the check runs over the
    paragraph's sentences rather than one sentence at a time.
    """
    findings: list[Finding] = []
    negatives = re.compile(
        r"^\s*(?:not\b|"
        r"(?:it|they|we|you)\s+(?:was|were|is|are)\s+not\b|"
        r"(?:it|they|we|you)\s+(?:was|were|is|are)n'?t\b|"
        r"it'?s not\b)",
        re.IGNORECASE,
    )
    for paragraph in document.paragraphs:
        spans = exempt_spans(paragraph.text)
        sentences = document.sentences_for(paragraph)
        for index in range(len(sentences) - 1):
            first, first_offset = sentences[index]
            second, second_offset = sentences[index + 1]
            if not negatives.match(first) or not negatives.match(second):
                continue
            if _is_exempt(first_offset, spans) or _is_exempt(second_offset, spans):
                continue
            findings.append(
                Finding(
                    rule_id="negative-listing",
                    line=document.line_of(paragraph, first_offset),
                    column=document.column_of(paragraph, first_offset),
                    message="negative listing",
                    excerpt=_excerpt(first.strip() + " " + second.strip()),
                )
            )
    return findings


def _check_lazy_extreme(document: Document) -> list[Finding]:
    """A sweeping claim standing in for specifics.

    The reference calls these "false authority. Use specifics instead of sweeping
    claims." So the rule fires on a general claim about a class of people, not on
    a specific fact that happens to use the word "nobody".

    "Everyone always ships on Friday" is the tell. "Nobody rolled it back" is a
    specific fact about one release, and flagging it would be crying wolf.
    """
    findings: list[Finding] = []
    # A universal subject paired with a sweeping adverb.
    sweeping = re.compile(
        r"\b(?:everyone|everybody|anyone|anybody|nobody|no one|people|"
        r"developers?|engineers?|teams?|companies|users?|customers?)\b"
        r"[^.!?]{0,40}\b(?:always|never|invariably|without fail)\b",
        re.IGNORECASE,
    )
    # A sweeping adverb over a generic subject, in either order.
    reversed_sweeping = re.compile(
        r"\b(?:always|never)\b[^.!?]{0,30}\b(?:everyone|everybody|anyone|anybody|"
        r"people|developers?|engineers?|teams?|companies|users?)\b",
        re.IGNORECASE,
    )
    for paragraph in document.paragraphs:
        spans = exempt_spans(paragraph.text)
        for pattern in (sweeping, reversed_sweeping):
            for match in pattern.finditer(paragraph.text):
                if _is_exempt(match.start(), spans):
                    continue
                findings.append(
                    Finding(
                        rule_id="lazy-extreme",
                        line=document.line_of(paragraph, match.start()),
                        column=document.column_of(paragraph, match.start()),
                        message="lazy extreme",
                        excerpt=_excerpt(match.group(0)),
                    )
                )
                break
    return findings


_CUSTOM_CHECKS: dict[str, Callable[[Document], list[Finding]]] = {
    "sentence-length-match": _check_sentence_length_match,
    "punchy-ending": _check_punchy_ending,
    "adverb": _check_adverb,
    "question-answered": _check_question_answered,
    "staccato-fragmentation": _check_staccato_fragmentation,
    "negative-listing": _check_negative_listing,
    "three-item-list": _check_three_item_list,
    "lazy-extreme": _check_lazy_extreme,
}


def _excerpt(text: str, limit: int = 72) -> str:
    collapsed = " ".join(text.split())
    if len(collapsed) > limit:
        collapsed = collapsed[: limit - 1] + "…"
    return collapsed


def _excerpt_at(text: str, start: int, end: int, limit: int = 72) -> str:
    """Return bounded context around a match while keeping the match visible."""
    start = max(0, min(start, len(text)))
    end = max(start, min(end, len(text)))
    match_length = end - start
    if match_length >= limit:
        return _excerpt(text[start:end], limit)

    context = max(1, (limit - match_length) // 2)
    left = max(0, start - context)
    right = min(len(text), end + context)
    excerpt = " ".join(text[left:right].split())
    if left > 0:
        excerpt = f"… {excerpt}"
    if right < len(text):
        excerpt = f"{excerpt} …"
    return excerpt


def _overlaps(span: tuple[int, int], seen: Sequence[tuple[int, int]]) -> bool:
    """Whether a match overlaps a previously accepted match span."""
    start, end = span
    return any(start < prior_end and prior_start < end for prior_start, prior_end in seen)


# ---------------------------------------------------------------------------
# Linting
# ---------------------------------------------------------------------------


def lint_document(document: Document, only: Sequence[str] | None = None) -> list[Finding]:
    findings: list[Finding] = []
    selected = set(only) if only else None

    for rule in RULES:
        if selected is not None and rule.id not in selected:
            continue
        if rule.kind == "custom":
            checker = _CUSTOM_CHECKS[rule.id]
            findings.extend(checker(document))
            continue

        compiled = [re.compile(pattern, re.IGNORECASE) for pattern in rule.patterns]

        if rule.kind == "sentence":
            for paragraph in document.paragraphs:
                spans = exempt_spans(paragraph.text)
                for sentence, offset in document.sentences_for(paragraph):
                    seen: list[tuple[int, int]] = []
                    for pattern in compiled:
                        for match in pattern.finditer(sentence):
                            span = (match.start(), match.end())
                            if _overlaps(span, seen):
                                continue
                            seen.append(span)
                            if _is_exempt(offset + match.start(), spans):
                                continue
                            line = document.line_of(paragraph, offset + match.start())
                            findings.append(
                                Finding(
                                    rule_id=rule.id,
                                    line=line,
                                    column=document.column_of(paragraph, offset + match.start()),
                                    message=rule.message,
                                    excerpt=_excerpt_at(sentence, match.start(), match.end()),
                                )
                            )
        else:
            for paragraph in document.paragraphs:
                spans = exempt_spans(paragraph.text)
                seen = []
                for pattern in compiled:
                    for match in pattern.finditer(paragraph.text):
                        span = (match.start(), match.end())
                        if _overlaps(span, seen):
                            continue
                        seen.append(span)
                        if _is_exempt(match.start(), spans):
                            continue
                        line = document.line_of(paragraph, match.start())
                        findings.append(
                            Finding(
                                rule_id=rule.id,
                                line=line,
                                column=document.column_of(paragraph, match.start()),
                                message=rule.message,
                                excerpt=_excerpt_at(paragraph.text, match.start(), match.end()),
                            )
                        )

    findings.sort(key=lambda item: (item.line, item.column, item.rule_id))
    return findings


def lint_file(path: Path, only: Sequence[str] | None = None) -> list[Finding]:
    return lint_document(parse_document(path), only)


# File extensions the linter recognises as prose when it walks a directory.
# Markdown is the package's own format, and the rest are the formats a
# writer or a publishing tool actually hands over.
PROSE_SUFFIXES = frozenset(
    {".md", ".markdown", ".mdx", ".txt", ".text", ".rst", ".adoc", ".org", ".tex"}
)

# The path that means standard input.
STDIN_PATH = "-"


def iter_paths(targets: Sequence[str]) -> Iterator[Path]:
    for target in targets:
        path = Path(target)
        if path.is_dir():
            for candidate in sorted(path.rglob("*")):
                if candidate.is_file() and candidate.suffix.lower() in PROSE_SUFFIXES:
                    yield candidate
        else:
            yield path


def lint_stdin(
    text: str,
    label: str = "<stdin>",
    only: Sequence[str] | None = None,
) -> list[Finding]:
    """Lint text read from standard input.

    A pipe is how prose reaches a tool from an editor, a generator, or another
    program, so the linter accepts one.
    """
    document = parse_text(text, Path(label))
    return lint_document(document, only)


def parse_text(text: str, path: Path) -> Document:
    """Build a document from text already in memory.

    A frontmatter opener on the first line must have a closing ``---`` line.
    An unclosed block is rejected instead of silently suppressing the input.
    """
    lines = text.splitlines()
    paragraphs: list[Paragraph] = []
    buffer: list[str] = []
    buffer_line = 0
    offsets: list[tuple[int, int]] = []
    source_columns: list[int] = []
    content_length = 0
    in_fence = False
    in_frontmatter = False

    def flush() -> None:
        nonlocal buffer, buffer_line, offsets, source_columns, content_length
        if buffer:
            paragraphs.append(
                Paragraph(
                    text="\n".join(buffer),
                    line=buffer_line,
                    line_offsets=list(offsets),
                    line_columns=list(source_columns),
                )
            )
        buffer = []
        offsets = []
        source_columns = []
        content_length = 0

    for number, raw in enumerate(lines, start=1):
        if in_frontmatter:
            if raw.strip() == "---":
                in_frontmatter = False
            continue
        if number == 1 and raw.strip() == "---":
            in_frontmatter = True
            continue
        if _is_fence(raw):
            in_fence = not in_fence
            flush()
            continue
        if in_fence:
            continue
        if not _is_prose(raw):
            flush()
            continue
        stripped = _strip_markup(raw)
        if not stripped:
            flush()
            continue
        if buffer and _is_list_item(raw):
            flush()
        if buffer:
            # Keep the paragraph offset incrementally. Rejoining the complete
            # buffer for every wrapped line makes parsing quadratic.
            content_length += 1
        else:
            buffer_line = number
            offsets = []
            source_columns = []
            content_length = 0
        offsets.append((content_length, number))
        source_columns.append(max(1, raw.find(stripped) + 1))
        buffer.append(stripped)
        content_length += len(stripped)
    flush()

    if in_frontmatter:
        raise ParseError(f"{path}: unclosed frontmatter; expected a closing '---' line")

    return Document(path=path, paragraphs=paragraphs, lines=lines)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="lint.py",
        description="Apply the stop-slop rules to prose and report every match.",
    )
    parser.add_argument("paths", nargs="*", help="files or directories to lint")
    parser.add_argument("--rule", action="append", help="limit to this rule id (repeatable)")
    parser.add_argument("--quiet", action="store_true", help="report counts only")
    parser.add_argument(
        "--list-rules",
        action="store_true",
        help="print every rule with its reference anchor and exit",
    )
    args = parser.parse_args(argv)

    if args.list_rules:
        for rule in RULES:
            print(f"{rule.id}\t{rule.reference}\t{rule.anchor}\t{rule.quick_check}")
        return 0

    if not args.paths:
        parser.error("no paths given")

    unknown = [rule for rule in (args.rule or []) if rule not in RULES_BY_ID]
    if unknown:
        parser.error(f"unknown rule id(s): {', '.join(unknown)}")

    total = 0
    for path in iter_paths(args.paths):
        try:
            if str(path) == STDIN_PATH:
                findings = lint_stdin(sys.stdin.read(), only=args.rule)
            else:
                if not path.is_file():
                    print(f"lint.py: not a file: {path}", file=sys.stderr)
                    return 2
                findings = lint_file(path, args.rule)
        except ParseError as error:
            print(f"lint.py: {error}", file=sys.stderr)
            return 2
        total += len(findings)
        for finding in findings:
            if not args.quiet:
                print(finding.format(str(path)))

    if args.quiet:
        print(f"{total} finding(s)")
    return 1 if total else 0


if __name__ == "__main__":
    sys.exit(main())
