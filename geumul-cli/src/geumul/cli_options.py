# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-cli's mycelium/cli_options.py: `rewrite`, `emits_json` and
# `confirms` as Mycelium has them. geumul's: `in_project` (in the place of
# `in_room`) and its help texts; `acts_as`, `in_room` and `paged` are left out
# until a command needs them.

"""Options every command spells, defaults and resolves the same way.

Agents type a CLI the way they type every other one, so a flag that is spelled
one way here and another way there, or required on one command and optional on
the next, is a command that fails for no reason they can see. Each shared
option is one decorator, put under ``@app.command``::

    @app.command("get")
    @in_project()
    @emits_json()
    def get(project: Path | None, ...): ...

A decorator rewrites the command's signature, so Typer shows the option the
same way everywhere, and resolves it before the command runs, so the body gets
a plain value: ``project`` is the project's root (or None outside one).

``geumul.cli_audit`` checks the whole CLI against these shapes.
"""

from __future__ import annotations

import functools
import inspect
import re
from typing import TYPE_CHECKING, Any

import typer

if TYPE_CHECKING:
    from collections.abc import Callable

#: How each shared option is spelled. The audit reads these.
PROJECT_FLAGS = ("--project", "-p")
JSON_FLAGS = ("--json",)
YES_FLAGS = ("--yes", "-y")

PROJECT_HELP = "The project: a folder in its git repository (default: the one this runs in)."
JSON_HELP = "Print one JSON object (the same as `geumul --json <command>`)."
YES_HELP = "Go ahead without asking."

_CTX = "cli_context"


# ── the rewrite every decorator shares ───────────────────────────────────────


#: The command line as given (without the program), for the rare option Typer
#: can't describe; set by ``cli.invoke``.
RAW_ARGV: list[str] = []


def optional_value(flag: str, pattern: str) -> str | None:
    """The word after ``flag`` on the command line when it matches ``pattern``, as
    the TypeScript's parseArgs takes an optional value (``--version`` or
    ``--version 3``). Typer has no such option, so the flag is a bool and its
    value, which arrives as an argument, is taken back here."""
    argv = RAW_ARGV
    for i, a in enumerate(argv):
        if a == "--":
            break
        if a.startswith(flag + "="):
            return a.split("=", 1)[1]
        if a == flag and i + 1 < len(argv) and re.fullmatch(pattern, argv[i + 1]):
            return argv[i + 1]
    return None


def declared(signature: inspect.Signature) -> set[str]:
    """Every flag a signature already declares."""
    out: set[str] = set()
    for p in signature.parameters.values():
        decls = getattr(p.default, "param_decls", None) or ()
        default = getattr(p.default, "default", None)
        if isinstance(default, str) and default.startswith("-"):
            out.add(default)
        out.update(d for d in decls if isinstance(d, str))
    return out


def _flags_of(p: inspect.Parameter) -> set[str]:
    return declared(inspect.Signature([p]))


def _context_param(signature: inspect.Signature) -> str | None:
    """The name of the command's own ``typer.Context`` parameter, if it has one."""
    for p in signature.parameters.values():
        if p.annotation is typer.Context:
            return p.name
    return None


def rewrite(
    fn: Callable[..., Any],
    *,
    replace: dict[str, inspect.Parameter] | None = None,
    add: list[inspect.Parameter] | None = None,
    needs_context: bool = False,
    before: Callable[[dict[str, Any], dict[str, Any], typer.Context | None], None],
) -> Callable[..., Any]:
    """Give ``fn`` a new signature and run ``before`` on its arguments first.

    ``replace`` swaps a parameter's declaration (the flags it answers to); ``add``
    appends options the command never sees. ``before(kwargs, extras, ctx)``
    receives the command's own arguments to fill in, the added options' values,
    and the click context when ``needs_context``.
    """
    replace = replace or {}
    add = add or []
    signature = inspect.signature(fn, eval_str=True)
    name = getattr(fn, "__name__", repr(fn))
    for param in replace:
        if param not in signature.parameters:
            msg = f"{name} has no parameter {param!r}"
            raise TypeError(msg)
    others = [p for p in signature.parameters.values() if p.name not in replace]
    wanted = (
        set().union(*(_flags_of(p) for p in [*replace.values(), *add]))
        if (replace or add)
        else set()
    )
    taken = wanted & declared(inspect.Signature(others))
    if taken:
        msg = f"{name} already uses {', '.join(sorted(taken))}"
        raise TypeError(msg)

    params = [replace.get(p.name, p) for p in signature.parameters.values()]
    ctx_name = _context_param(signature)
    extra = list(add)
    if needs_context and ctx_name is None:
        extra.append(
            inspect.Parameter(_CTX, inspect.Parameter.KEYWORD_ONLY, annotation=typer.Context)
        )
    tail = [p for p in params if p.kind is inspect.Parameter.VAR_KEYWORD]
    head = [
        p.replace(kind=inspect.Parameter.KEYWORD_ONLY)
        for p in params
        if p.kind is not inspect.Parameter.VAR_KEYWORD
    ]
    new_signature = signature.replace(parameters=[*head, *extra, *tail])
    added = {p.name for p in add}

    @functools.wraps(fn)
    def wrapper(**kwargs: Any) -> Any:
        extras = {k: kwargs.pop(k) for k in list(kwargs) if k in added}
        ctx = kwargs.pop(_CTX, None) if ctx_name is None else kwargs.get(ctx_name)
        before(kwargs, extras, ctx)
        return fn(**kwargs)

    # What Typer reads to build the command (inspect.signature honors it).
    wrapper.__signature__ = new_signature  # ty: ignore[missing-attribute]
    wrapper.__annotations__ = {p.name: p.annotation for p in new_signature.parameters.values()}
    return wrapper


def _option(
    name: str, annotation: Any, default: Any, flags: tuple[str, ...], help: str
) -> inspect.Parameter:  # noqa: A002 - typer's word
    return inspect.Parameter(
        name,
        inspect.Parameter.KEYWORD_ONLY,
        annotation=annotation,
        default=typer.Option(default, *flags, help=help, show_default=default not in (None, False)),
    )


def _report(error: Exception) -> None:
    """A GeumulError raised while resolving, said the way commands say one."""
    from geumul.error_handler import print_error

    print_error(error)


# ── the options ──────────────────────────────────────────────────────────────


# ── the options ──────────────────────────────────────────────────────────────


def in_project(
    param: str = "project", *, required: bool = False, folder: bool = False
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """``--project``/``-p``. Resolved to the project's root (``caller.project``'s
    order): the given folder's git repository, else the one the command runs in,
    else None, or with ``required`` an error saying how to give one. With
    ``folder``, the asset and scene commands' rule (``caller.project_folder``):
    the folder as given, or GEUMUL_PROJECT, else the repository here, else here."""

    def decorate(fn: Callable[..., Any]) -> Callable[..., Any]:
        option = _option(param, str | None, None, PROJECT_FLAGS, PROJECT_HELP)

        def before(kwargs: dict[str, Any], _extras: dict[str, Any], _ctx: Any) -> None:
            from geumul import caller, remote
            from geumul.exceptions import GeumulError, UsageError

            try:
                if remote.ACTIVE:
                    # On a remote, --project names its shared project; here is only where files come from.
                    remote.PROJECT = kwargs.get(param)
                    kwargs[param] = (
                        caller.project_folder(None) if folder else caller.project(None).value
                    )
                    return
                if folder:
                    kwargs[param] = caller.project_folder(kwargs.get(param))
                    return
                root = caller.project(kwargs.get(param)).value
                if root is None and required:
                    raise UsageError(
                        "this needs a project: run it inside one (a git repository), or give --project"
                    )
                kwargs[param] = root
            except GeumulError as e:
                _report(e)

        return rewrite(fn, replace={param: option}, before=before)

    return decorate


def emits_json(param: str | None = None) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """``--json`` after the command, the same as ``geumul --json`` before it.

    Either way the answer lands in ``ctx.obj["json"]`` (what most commands
    read) and, when the command has a ``param`` for it, in that.
    """

    def decorate(fn: Callable[..., Any]) -> Callable[..., Any]:
        local = "json_flag"
        option = _option(param or local, bool, False, JSON_FLAGS, JSON_HELP)

        def before(kwargs: dict[str, Any], extras: dict[str, Any], ctx: Any) -> None:
            given = kwargs.get(param, False) if param else extras.get(local, False)
            obj = ctx.ensure_object(dict) if ctx is not None else {}
            wanted = bool(given or obj.get("json"))
            obj["json"] = wanted
            if param:
                kwargs[param] = wanted

        if param:
            return rewrite(fn, replace={param: option}, needs_context=True, before=before)
        return rewrite(fn, add=[option], needs_context=True, before=before)

    return decorate


def confirms(
    param: str = "yes", *, also_force: bool = False
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """``--yes``/``-y``: go ahead without asking. ``also_force`` keeps
    ``--force``/``-f`` as a second spelling where that is what it used to be."""

    def decorate(fn: Callable[..., Any]) -> Callable[..., Any]:
        flags = (*YES_FLAGS, "--force", "-f") if also_force else YES_FLAGS
        option = _option(param, bool, False, flags, YES_HELP)
        return rewrite(fn, replace={param: option}, before=lambda *_: None)

    return decorate
