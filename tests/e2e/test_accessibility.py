"""Automated accessibility rules on every screen, and large text."""

import pytest
from playwright.sync_api import Page, expect

from conftest import ROOT, start_race, wait_until_rendering

AXE = (ROOT / "node_modules/axe-core/axe.min.js").read_text()
QUICK = "?display.fullscreen=0&render.max_pixel_ratio=0.3"


def violations(page: Page) -> list[str]:
    # Not a script tag, which the page's security policy refuses.
    page.evaluate(AXE)
    return page.evaluate(
        """async () => {
          const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
          const { violations } = await axe.run({ runOnly: tags });
          return violations.map((v) =>
            `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 120)).join(' ; ')}`);
        }"""
    )


def test_no_detectable_accessibility_problems(page: Page) -> None:
    problems = {}
    page.goto(f"./{QUICK}&race.laps=1&debug.start_progress=3.5")
    wait_until_rendering(page)
    problems["start"] = violations(page)
    page.locator("#about-button").click()
    problems["about"] = violations(page)
    # The keyboard stays on it, and goes back to where it was.
    for _ in range(12):
        page.keyboard.press("Tab")
        behind = "() => document.activeElement.closest('#start')?.id"
        assert page.evaluate(behind) is None
    page.locator("#about-close").click()
    expect(page.locator("#about-button")).to_be_focused()
    start_race(page)
    page.locator("#pause-button").click()
    expect(page.locator("#pause")).to_be_visible()
    problems["paused"] = violations(page)
    page.locator("#resume").click()
    page.wait_for_function("() => window.chariot.race.phase === 'finished'")
    expect(page.locator("#finish")).to_be_visible()
    problems["finish"] = violations(page)
    assert {screen: found for screen, found in problems.items() if found} == {}


@pytest.mark.parametrize("size", [(844, 390), (667, 375)])
def test_with_large_text_every_button_can_be_reached(page: Page, size: tuple[int, int]) -> None:
    page.set_viewport_size({"width": size[0], "height": size[1]})
    page.goto(f"./{QUICK}")
    wait_until_rendering(page)
    # As a browser's own setting for larger text does.
    page.evaluate(
        """() => {
          const sized = [...document.querySelectorAll('#start *, #about *')]
            .map((e) => [e, parseFloat(getComputedStyle(e).fontSize)]);
          for (const [e, size] of sized) e.style.fontSize = `${size * 2}px`;
        }"""
    )
    for button in ("#race-button", "#sound-toggle", "#about-button"):
        page.locator(button).scroll_into_view_if_needed()
        box = page.locator(button).bounding_box()
        assert box is not None
        assert 0 <= box["x"] and box["x"] + box["width"] <= size[0], button
        assert 0 <= box["y"] and box["y"] + box["height"] <= size[1], button
    page.locator("#about-button").click()
    page.locator("#about-close").click()
    expect(page.locator("#about")).to_be_hidden()
