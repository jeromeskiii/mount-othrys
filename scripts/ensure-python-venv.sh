#!/usr/bin/env bash

# Ensure a Python virtualenv is usable after a checkout move or interpreter change.
# A venv embeds absolute interpreter paths in its launcher scripts, so an existing
# directory can look present while its pip entry point is no longer executable.
ensure_python_venv() {
    local venv_dir="$1"

    case "$venv_dir" in
        .venv|*/.venv) ;;
        *)
            echo "Error: refusing to manage a non-.venv path: $venv_dir" >&2
            return 2
            ;;
    esac

    if [ -d "$venv_dir" ] && {
        [ ! -x "$venv_dir/bin/python" ] ||
        ! "$venv_dir/bin/python" -m pip --version >/dev/null 2>&1 ||
        [ ! -x "$venv_dir/bin/pip" ] ||
        ! "$venv_dir/bin/pip" --version >/dev/null 2>&1
    }; then
        echo "Existing virtualenv is stale; recreating $venv_dir" >&2
        rm -rf "$venv_dir"
    fi

    python3 -m venv "$venv_dir"
}
