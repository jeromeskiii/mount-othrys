from pathlib import Path
from typing import Any

from othrys import ToolContext, make_dispatcher as _make_othrys_dispatcher, tool_specs as _othrys_tool_specs

_ANALYSIS_TOOLS = frozenset({"bash", "read", "list_dir"})


def tool_specs(*, workdir: Path) -> list[dict[str, Any]]:
    """Expose Iapetus's read-only analysis tools to the model."""
    ctx = ToolContext.from_env(workdir, package_default=_ANALYSIS_TOOLS)
    return _othrys_tool_specs(ctx)


def make_dispatcher(*, workdir: Path) -> Any:
    ctx = ToolContext.from_env(workdir, package_default=_ANALYSIS_TOOLS)
    return _make_othrys_dispatcher(ctx)
