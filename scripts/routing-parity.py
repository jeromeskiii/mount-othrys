#!/usr/bin/env python3
"""Emit the Python loader's view of the routing table in canonical form.

Paired with ``engine/scripts/routing-parity.mjs``. Both sides parse the same
``routing.table.json`` into their own types, so nothing in the build caught the
two drifting apart. This script is the Python half of that comparison; see
``scripts/check-routing-parity.sh`` for the diff.

Only structural fields and routing decisions are emitted. The human-readable
``reason`` string is deliberately excluded: it is prose, and a wording change
must not fail the gate.
"""

from __future__ import annotations

import json
import sys

from othrys.routing import load_examples, load_table, match_rule


def main() -> int:
    entries = [
        {
            "id": e.id,
            "titan": e.titan,
            "weight": e.weight,
            "patterns": [{"source": p.source, "flags": p.flags} for p in e.patterns],
        }
        for e in load_table()
    ]

    decisions = []
    for message, _expected in load_examples():
        match = match_rule(message)
        decisions.append(
            {
                "message": message,
                "titan": match.titan if match else None,
                "entryId": match.entry_id if match else None,
                "weight": match.weight if match else None,
                "pattern": match.pattern if match else None,
            }
        )

    # Compact, key-sorted: the gate compares semantics, never formatting.
    json.dump(
        {"entries": entries, "decisions": decisions},
        sys.stdout,
        sort_keys=True,
        separators=(",", ":"),
    )
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())