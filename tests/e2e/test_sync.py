"""Best times and choices on two devices, through a relay in a local process."""

import socket
import subprocess
import time
import urllib.request
import uuid
from collections.abc import Callable, Iterator

import pytest
from playwright.sync_api import Browser, Page, Route, expect

from conftest import ROOT, wait_until_rendering

RELAY = "https://sync.dcs2002.org"
BESTS = "circus-maximus.best"
# Few pixels: two devices at once are slow to draw without a graphics card.
QUICK = "?race.gate_seconds=0&display.fullscreen=0&render.max_pixel_ratio=0.2"


@pytest.fixture(scope="module")
def relay() -> Iterator[str]:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    proc = subprocess.Popen(["node", "kit/relay/test-server.ts", str(port)], cwd=ROOT)
    for _ in range(100):
        try:
            socket.create_connection(("localhost", port), timeout=1).close()
            break
        except OSError:
            time.sleep(0.05)
    yield f"http://localhost:{port}"
    proc.kill()
    proc.wait()


@pytest.fixture
def join_in(browser: Browser, base_url: str, relay: str) -> Iterator[Callable[..., Page]]:
    """Another device. The site is the one that is published, so its relay is stood in for."""
    contexts = []
    errors: list[str] = []

    def answer(route: Route) -> None:
        url = route.request.url.replace(RELAY, relay)
        body = route.request.post_data_buffer
        with urllib.request.urlopen(urllib.request.Request(url, data=body)) as reply:  # noqa: S310
            route.fulfill(
                body=reply.read(),
                headers={"access-control-allow-origin": "*", "content-type": "application/json"},
            )

    def make(fragment: str = "", bests: str = "") -> Page:
        context = browser.new_context(service_workers="block")
        contexts.append(context)
        context.route(f"{RELAY}/**", answer)
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        if bests:
            page.goto(f"{base_url}{QUICK}")
            page.evaluate("([key, value]) => localStorage.setItem(key, value)", [BESTS, bests])
        page.goto(f"{base_url}{QUICK}{'&again' if bests else ''}{fragment}")
        wait_until_rendering(page)
        return page

    yield make
    for context in contexts:
        context.close()
    assert errors == []


def bests(page: Page) -> dict[str, float]:
    return page.evaluate("key => JSON.parse(localStorage.getItem(key) ?? '{}')", BESTS)


def come_back(page: Page) -> None:
    """Returning to the game makes it look at once, rather than within 30 seconds."""
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")


def test_two_devices_share_choices_and_the_faster_times(join_in: Callable[..., Page]) -> None:
    phone = join_in(f"#invite=test-{uuid.uuid4().hex}", '{"7:normal": 120, "7:easy": 100}')
    sync = phone.locator("#sync")
    # A and D steer, but must still be typed in a name.
    name = sync.get_by_label("Name for this device")
    name.fill("")
    name.press_sequentially("Dad a")
    sync.get_by_role("button", name="Turn on sync").click()
    expect(sync).to_contain_text("Dad a (this device)")
    sync.get_by_role("button", name="Add a device").click()
    link = sync.get_by_label("Link").input_value()

    tablet = join_in(link[link.index("#") :], '{"7:normal": 110, "3:hard": 60}')
    assert "join=" not in tablet.url
    other = tablet.locator("#sync")
    other.get_by_role("button", name="Join").click()
    tablet.get_by_role("button", name="Combine", exact=True).click()
    expect(sync).to_contain_text("It should show", timeout=40_000)
    sync.get_by_role("button", name="Add", exact=True).click()
    expect(other).to_contain_text("(this device)", timeout=40_000)

    together = {"7:normal": 110, "7:easy": 100, "3:hard": 60}
    tablet.wait_for_function("key => localStorage.getItem(key)?.includes('7:easy')", arg=BESTS)
    assert bests(tablet) == together
    tablet.locator("#about-close").click()
    tablet.locator("button[data-faction=veneta]").click()
    for _ in range(40):
        come_back(phone)
        phone.wait_for_timeout(250)
        faction = phone.evaluate("window.chariot.choices.faction")
        if bests(phone) == together and faction == "veneta":
            break
    assert bests(phone) == together
    phone.locator("#about-close").click()
    expect(phone.locator("button[data-faction=veneta]")).to_have_attribute("aria-checked", "true")
