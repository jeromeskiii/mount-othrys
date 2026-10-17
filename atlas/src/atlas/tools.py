from pathlib import Path

from othrys import ToolContext, make_dispatcher as _make_dispatcher, tool_specs as _tool_specs

_ATLAS_TOOLS = frozenset({"read", "list_dir"})


def tool_specs(ctx: ToolContext | None = None) -> list[dict]:
    workdir = ctx.workdir if ctx is not None else Path.cwd()
    return _tool_specs(ToolContext(workdir=workdir, allowed_tools=_ATLAS_TOOLS))


def make_dispatcher(ctx: ToolContext):
    return _make_dispatcher(
        ToolContext(workdir=ctx.workdir, timeout=ctx.timeout, allowed_tools=_ATLAS_TOOLS)
    )
