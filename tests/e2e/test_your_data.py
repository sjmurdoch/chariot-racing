"""Export, import and delete, on the About screen."""

import json
from pathlib import Path

from playwright.sync_api import Page, expect

from conftest import ROOT, ConsoleLog, wait_until_rendering

EXPORT = ROOT / "tests/fixtures/export-v1.json"
SAVED = "() => Object.fromEntries(Object.entries(localStorage).map(([k, v]) => [k, JSON.parse(v)]))"


def test_export_import_and_delete(page: Page, console: ConsoleLog, tmp_path: Path) -> None:
    page.goto("./?display.fullscreen=0&render.max_pixel_ratio=0.3")
    page.evaluate("localStorage['circus-maximus.best'] = JSON.stringify({'7:normal': 110})")
    wait_until_rendering(page)
    page.locator("#about-button").click()
    data = page.locator("#your-data")

    with page.expect_file_chooser() as chooser:
        data.get_by_role("button", name="Import…").click()
    chooser.value.set_files(EXPORT)
    expect(data.get_by_role("status")).to_contain_text("Imported 2 best times.")
    saved = page.evaluate(SAVED)
    # The faster of each, whichever was here first.
    assert saved["circus-maximus.best"] == {"7:normal": 110, "3:hard": 60}
    assert saved["circus-maximus.choices"]["faction"] == "veneta"

    with page.expect_download() as download:
        data.get_by_role("button", name="Export").click()
    download.value.save_as(tmp_path / "export.json")
    exported = json.loads((tmp_path / "export.json").read_text())
    assert (exported["app"], exported["version"]) == ("chariot-racing", 1)
    assert exported["data"]["bests"] == {"7:normal": 110, "3:hard": 60}

    remove = data.get_by_role("button", name="Delete everything…")
    remove.click()
    page.keyboard.press("Escape")
    expect(page.get_by_role("dialog", name="Delete everything?")).to_have_count(0)
    expect(page.locator("#about")).to_be_visible()
    assert page.evaluate(SAVED) == saved
    remove.click()
    page.get_by_role("dialog", name="Delete everything?").get_by_role(
        "button", name="Delete everything"
    ).click()
    expect(data.get_by_role("status")).to_contain_text("Everything has been deleted")
    assert page.evaluate(SAVED) == {}
    assert console.page_errors == []
    assert console.of_type("error") == []
