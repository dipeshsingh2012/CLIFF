---
trigger: glob
globs: "**/*.py"
description: "Idiomatic Python 3.11+ conventions, typing, naming, error handling, and docstrings for CLIFF"
---

# Python Style, Typing & Idioms (Python 3.11+)

> CI runs **Python 3.11** (`.github/workflows/ci.yml`), even though local dev may run 3.14. Avoid Python 3.12+ syntax (no PEP 695 `type X = ...` statements or `class Foo[T]:` generic syntax).

## Typing & Structured Data
- **Strict typing:** Annotate all function parameters, return types, and class attributes. Avoid `Any` unless interfacing with untyped external libraries (and narrow it immediately).
- **Modern 3.11+ syntax:** Use built-in generics (`list[str]`, `dict[str, int]`), union operators (`X | None`), `collections.abc` (`Sequence`, `Mapping`, `Iterable`), `typing.TypeAlias` / `TypeVar`, and `pathlib.Path` instead of `os.path`.
- **Structured boundaries:** Use `@dataclass(frozen=True, slots=True)` or Pydantic v2 models (`ConfigDict(extra="forbid")`) instead of passing untyped nested dictionaries across module boundaries.

## Naming Conventions (PEP 8 + Clarity)
- **Modules & packages:** Short, lowercase `snake_case` (`ai_engine.py`, `scraper.py`, not `AiEngine.py` or `utils.py`). Avoid vague catch-all names like `helpers.py`, `misc.py`, or `manager.py`.
- **Classes & Exceptions:** `PascalCase`. Suffix custom exceptions with `Error` (`UnsafeUrlError`, not `UnsafeUrlException`).
- **Functions & variables:** Descriptive `snake_case` verbs for functions (`parse_job_intelligence`, `fetch_and_parse_url`) and nouns for variables (`retry_count`, `timeout_seconds`—include units when ambiguous).
- **Booleans:** Prefix predicates with `is_`, `has_`, `can_`, or `should_` (`is_easy_apply`, `has_valid_scheme`).
- **Constants & TypeVars:** `UPPER_SNAKE_CASE` for module constants (`MAX_FETCH_BYTES = 5_000_000`); concise `PascalCase` for `TypeVar`s (`T = TypeVar("T")`).
- **Private members:** Prefix internal helpers and attributes with a single leading underscore (`_mask_db_url`, `_call_llm_json`).

## Idiomatic Python
- **Pythonic constructs:** Prefer comprehensions, generator expressions, `enumerate()`, `zip(..., strict=True)`, `itertools`, and structural pattern matching (`match`/`case`) over manual index loops and flag variables.
- **Guard clauses:** Return early on invalid inputs or edge cases to keep the happy path at low indentation.
- **Standard library first:** Prefer `pathlib`, `dataclasses`, `functools`, `itertools`, `contextlib`, `urllib.parse`, and `ipaddress` over extra dependencies or custom boilerplate.

## Errors, Resource Safety & Logging
- **Explicit errors:** Raise specific, descriptive exceptions. Never use bare `except:` or swallow `Exception` silently.
- **Resource safety:** Always manage files, locks, and network/DB clients (`httpx`, SQLModel `Session`) with `with` or `async with`. Never call blocking I/O inside `async def` functions.
- **Logging:** Use `logger = logging.getLogger("cliff.<module>")` with `%s` placeholder args and structured context; never leave `print()` statements in application code.

## Documentation
- **Explain *why*, not *what*:** Write concise Google-style docstrings on all public modules, classes, and functions covering purpose, `Args`, `Returns`, and `Raises`. Do not restate the function signature in prose.
- **Self-documenting code:** Rely on clear variable names and type hints rather than noisy line-by-line comments; reserve inline comments for non-obvious invariants, workarounds, or edge cases.
