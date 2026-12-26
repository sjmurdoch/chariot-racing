"""Pinch zoom: allowed on the menus, but not while steering."""

import pytest
from playwright.sync_api import Browser, Page, expect

from conftest import start_race, wait_until_rendering


@pytest.fixture
def phone(browser: Browser, browser_name: str, base_url: str):  # noqa: ANN201
    if browser_name != "chromium":
        pytest.skip("only Chromium can simulate a pinch")
    context = browser.new_context(
        base_url=base_url,
        viewport={"width": 844, "height": 390},
        is_mobile=True,
        has_touch=True,
    )
    yield context.new_page()
    context.close()


def pinch(page: Page, start: int, end: int) -> float:
    """Moves two fingers from `start` to `end` pixels either side of the middle.

    Returns the resulting zoom.
    """
    session = page.context.new_cdp_session(page)

    def touch(kind: str, spread: float | None = None) -> None:
        points = []
        if spread is not None:
            points = [{"x": 422 + side * spread, "y": 195, "id": side + 1} for side in (-1, 1)]
        session.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})

    touch("touchStart", start)
    for step in range(1, 11):
        touch("touchMove", start + (end - start) * step / 10)
    touch("touchEnd")
    page.wait_for_timeout(200)
    return page.evaluate("() => visualViewport.scale")


def test_menus_can_be_zoomed(phone: Page) -> None:
    phone.goto("./")
    wait_until_rendering(phone)
    assert pinch(phone, 60, 120) > 1.5


def test_a_race_cannot_be_zoomed_by_accident(phone: Page) -> None:
    phone.goto("./?display.fullscreen=0&race.gate_seconds=0")
    start_race(phone)
    assert pinch(phone, 60, 120) == pytest.approx(1)


def test_a_race_started_while_zoomed_can_be_zoomed_out(phone: Page) -> None:
    phone.goto("./?display.fullscreen=0&race.gate_seconds=0")
    wait_until_rendering(phone)
    assert pinch(phone, 60, 100) > 1.2
    phone.keyboard.press("Enter")
    expect(phone.locator("#start")).to_be_hidden()
    assert pinch(phone, 180, 50) == pytest.approx(1, abs=0.02)
    # Back to normal, so the race is protected again.
    assert pinch(phone, 60, 120) == pytest.approx(1, abs=0.02)
