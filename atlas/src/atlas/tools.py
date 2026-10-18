from typing import Any

from pathlib import Path

from othrys import ToolContext, make_dispatcher as _make_dispatcher, tool_specs as _tool_specs

_ATLAS_TOOLS = frozenset({"read", "list_dir"})


def atlas_context(ctx: ToolContext) -> ToolContext:
    """Atlas's own tool context, narrowed by the engine's grant (D-3).

    Atlas is read-only by design, so the result is intersected with
    `_ATLAS_TOOLS` regardless of what the environment asked for.
    """
    return ToolContext(
        workdir=ctx.workdir,
        timeout=ctx.timeout,
        allowed_tools=ctx.allowed_tools & _ATLAS_TOOLS,
    )


def tool_specs(ctx: ToolContext | None = None) -> list[dict[str, Any]]:
    workdir = ctx.workdir if ctx is not None else Path.cwd()
    if ctx is None:
        ctx = ToolContext.from_env(workdir, package_default=_ATLAS_TOOLS)
    return _tool_specs(atlas_context(ctx))


def make_dispatcher(ctx: ToolContext) -> Any:
    return _make_dispatcher(atlas_context(ctx))
