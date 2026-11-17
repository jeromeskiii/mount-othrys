# Vendored: stop-slop

`scripts/lint.py` is a pinned copy of the **stop-slop** rulebook linter.

| | |
|---|---|
| Upstream | https://github.com/jeromeskiii/stop-slop |
| Upstream commit | `de6e6ac20ad05a25817459a9bda93e544cf0a953` |
| Upstream date | 2026-11-01 |
| Upstream branch | `advisor/009-production-remediation-closure` (unpublished at the time of vendoring) |
| License | MIT (see `LICENSE`) |

## Why it is vendored

The rulebook lives in another repository, and at the time of vendoring that
repository published no release of the linter: `main` carried only
`scripts/verify.sh`. A gate that can only run on one machine is not a gate, so
the linter is pinned here.

The copy is a snapshot, not a fork. The upstream project remains the single
source of truth for the rulebook.

## What the copy needs

`scripts/lint.py` is self-contained. It cites `references/` in its messages
but never reads it at runtime, so only this one file is vendored.

## How the gate picks a linter

`scripts/check-prompt-slop.sh` searches in this order and prints the one it
used:

1. `$STOP_SLOP_LINT` — an explicit path, for testing against a newer upstream.
2. `<repo>/../stop-slop/scripts/lint.py` — a sibling checkout of the upstream.
3. `<repo>/vendor/stop-slop/scripts/lint.py` — **the pinned copy, always here.**

CI sets `STOP_SLOP_LINT` to the pinned copy, so a CI run and a local run
against the pinned copy check the same rules. A local run that picks up a
sibling checkout may check different rules; the gate prints which linter it
used so the difference is visible.

## How to update the copy

```bash
# from the stop-slop checkout
git checkout <the commit to pin>
cp scripts/lint.py <repo>/vendor/stop-slop/scripts/lint.py
cp LICENSE            <repo>/vendor/stop-slop/LICENSE
# then update the table above and run: bash scripts/check-prompt-slop.sh
```

If the upstream changes the rulebook in a way that flags this repository's
prose, that is the signal to reword the prose rather than to loosen the gate.
