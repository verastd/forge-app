"""Acceptance tests for issue #87: a light/dark theme switch for the Data app that
persists across reloads.

The behaviour in the browser is the Playwright spec's job (`tests/e2e/data-theme.spec.ts`,
which `make e2e` runs). These tests check that the pieces the task's Scope names exist and
do what the criteria say, and they work out the light palette's contrast from its tokens.
Skipped until the spec and the switch exist; the dark default is checked now.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from _shared import read, skip_until  # noqa: E402

ISSUE = 87
E2E = "tests/e2e/data-theme.spec.ts"
SWITCH = "apps/web/src/app/apps/data/ThemeSwitch.tsx"
THEME_CSS = "apps/web/src/app/apps/data/data-theme.module.css"
LAYOUT = "apps/web/src/app/apps/data/layout.tsx"
GLOBALS = "apps/web/src/app/globals.css"
STORAGE_KEY = "forge-data-theme"

implemented = skip_until(ISSUE, E2E, SWITCH, THEME_CSS)


def token(css: str, name: str) -> str:
    match = re.search(rf"--{re.escape(name)}\s*:\s*(#[0-9a-fA-F]{{3}}(?:[0-9a-fA-F]{{3}})?)\b", css)
    assert match, f"--{name} is set as a hex colour"
    return match.group(1)


def light_block(css: str) -> str:
    """The rules a light choice applies: whatever sits under a light selector."""
    blocks = re.findall(r"([^{}]*light[^{}]*)\{([^{}]*)\}", css)
    assert blocks, "the module has a light rule"
    return "\n".join(body for _, body in blocks)


def luminance(hex_colour: str) -> float:
    value = hex_colour.lstrip("#")
    if len(value) == 3:
        value = "".join(ch * 2 for ch in value)
    channels = [int(value[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]


def contrast(a: str, b: str) -> float:
    high, low = sorted((luminance(a), luminance(b)), reverse=True)
    return (high + 0.05) / (low + 0.05)


def test_dark_stays_the_default_palette() -> None:
    # Criterion 2: with no stored choice the Data app looks as it does today, rgb(6, 10, 18).
    root = read(GLOBALS)
    assert token(root, "bg").lower() == "#060a12"


@implemented
def test_the_switch_is_a_named_switch_that_remembers_the_choice() -> None:
    source = read(SWITCH)
    assert re.search(r"role=['\"{]?['\"]?switch", source), 'role="switch"'
    assert "Dark mode" in source, 'accessible name "Dark mode"'
    assert "aria-checked" in source
    assert STORAGE_KEY in source, f"choice stored under '{STORAGE_KEY}'"
    assert "localStorage" in source


@implemented
def test_the_data_layout_carries_the_theme_and_renders_the_switch() -> None:
    layout = read(LAYOUT)
    assert "ThemeSwitch" in layout
    assert "data-theme" in layout, "data-theme on the Data app wrapper"


@implemented
def test_the_light_palette_overrides_only_inside_the_data_wrapper() -> None:
    css = read(THEME_CSS)
    light = light_block(css)
    for name in ("bg", "bg-elev", "text", "text-muted"):
        token(light, name)
    # Criterion 6: the palette is scoped to the wrapper, not the page.
    assert not re.search(r"(^|[\s,}])(:root|html|body)\b[^{]*\{", css), "no global selectors"
    assert "data-theme" not in read("apps/web/src/app/layout.tsx")


@implemented
@pytest.mark.parametrize(("fg", "bg"), [("text", "bg"), ("text-muted", "bg-elev")])
def test_the_light_palette_reads_at_aa_contrast(fg: str, bg: str) -> None:
    light = light_block(read(THEME_CSS))
    ratio = contrast(token(light, fg), token(light, bg))
    assert ratio >= 4.5, f"--{fg} on --{bg} is {ratio:.2f}:1"


@implemented
def test_the_e2e_spec_covers_the_switch_the_reload_and_the_pages_outside() -> None:
    spec = read(E2E)
    for path in ("/apps/data", "/apps/data/actions", "/apps/data/sales"):
        assert path in spec
    assert "switch" in spec and "Dark mode" in spec
    assert "aria-checked" in spec
    assert "reload" in spec
    assert STORAGE_KEY in spec
    assert re.search(r"background-?[cC]olor|backgroundColor", spec)
    outside = r"goto\(\s*['\"]/(apps)?['\"]"
    assert re.search(outside, spec), "a page outside the Data app"


def test_no_theme_dependency_is_added() -> None:
    # Criterion 10 and the Risks: the switch is a small local hook, not next-themes.
    assert "next-themes" not in read("apps/web/package.json")
