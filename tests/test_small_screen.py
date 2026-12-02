"""Layouts on a clock whose screen is too low for them (a TC001 on AWTRIX NG)."""

from __future__ import annotations

import json

from homeassistant.config_entries import ConfigSubentryDataWithId
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_fire_mqtt_message,
)
from pytest_homeassistant_custom_component.typing import MqttMockHAClient

from custom_components.awtrix_studio.const import DOMAIN
from custom_components.awtrix_studio.drivers import DisplayInfo
from custom_components.awtrix_studio.templates import (
    build_lines_template,
    fit_to_screen,
)

PREFIX = "awtrixNG"


@pytest.fixture
def expected_lingering_timers() -> bool:
    """The mocked MQTT client leaves its periodic housekeeping timer behind."""
    return True


def test_display_info_small() -> None:
    """Only a size the clock told, lower than 16 pixels, is small."""
    assert DisplayInfo(32, 8, known=True).small is True
    assert DisplayInfo(52, 16, known=True).small is False
    # A guess is not small: the layouts stay until the clock tells its size.
    assert DisplayInfo().small is False


def test_fit_to_screen_drops_the_layout_and_its_fonts() -> None:
    options = {
        "entity_id": "sensor.h",
        "label": "Salon",
        "layout": "title_value",
        "value_font": "matrix-chunky8",
        "text_font": "matrix-light6",
        "icon": "lametric:9766",
    }
    fitted = fit_to_screen(options, small=True)
    assert fitted == {
        "entity_id": "sensor.h",
        "label": "Salon",
        "icon": "lametric:9766",
    }
    # The stored options are not changed.
    assert options["layout"] == "title_value"


def test_fit_to_screen_keeps_what_fits() -> None:
    options = {"entity_id": "sensor.h", "layout": "title_value"}
    assert fit_to_screen(options, small=False) is options
    plain = {"entity_id": "sensor.h"}
    assert fit_to_screen(plain, small=True) is plain


def test_a_notification_without_its_layout_is_plain_text() -> None:
    """Issue #46: a TC002 layout chosen on a TC001 becomes one text."""
    options = {
        "label": "Haustüre",
        "entity_id": "binary_sensor.door",
        "icon": "lametric:9766",
        "layout": "title_value",
        "segments": [{"entity_id": "binary_sensor.door"}],
    }
    assert '"regions"' in build_lines_template(options)
    template = build_lines_template(fit_to_screen(options, small=True))
    assert "regions" not in template
    assert '"text": shown | map(attribute="t") | join(" ")' in template


def small_screen_entry() -> MockConfigEntry:
    """An NG clock with an app and a notification, both with a TC002 layout."""
    return MockConfigEntry(
        domain=DOMAIN,
        title=PREFIX,
        unique_id=PREFIX,
        data={"firmware": "awtrix_ng", "prefix": PREFIX},
        subentries_data=[
            ConfigSubentryDataWithId(
                data={
                    "mode": "simple",
                    "app_name": "salon",
                    "entity_id": "sensor.h",
                    "label": "Salon",
                    "layout": "title_value",
                },
                subentry_id="app_salon",
                subentry_type="app",
                title="salon",
                unique_id="salon",
            ),
            ConfigSubentryDataWithId(
                data={
                    "mode": "simple",
                    "notification_name": "door",
                    "trigger_entity_id": "binary_sensor.door",
                    "trigger_state": "on",
                    "label": "Door",
                    "entity_id": "binary_sensor.door",
                    "icon": "",
                    "layout": "title_value",
                    "segments": [{"entity_id": "binary_sensor.door", "label": ""}],
                },
                subentry_id="notification_door",
                subentry_type="notification",
                title="door",
                unique_id="door",
            ),
        ],
    )


def tell_size(hass: HomeAssistant, width: int, height: int) -> None:
    async_fire_mqtt_message(
        hass,
        f"{PREFIX}/state/capabilities",
        json.dumps({"display": {"width": width, "height": height}}),
    )


async def test_layouts_follow_the_screen_size(
    hass: HomeAssistant, mqtt_mock: MqttMockHAClient
) -> None:
    """Issue #46: what was saved with a layout before the clock told its size
    is sent as plain text once it tells a 32 x 8 screen, and as a layout again
    on a larger one. The stored data is not changed."""
    entry = small_screen_entry()
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    manager = entry.runtime_data
    app = manager.apps["app_salon"]
    rule = manager.notifications["notification_door"]

    # The size is not known yet: the layouts are kept.
    assert '"regions"' in app.config.template
    assert rule.config.content["layout"] == "title_value"

    tell_size(hass, 32, 8)
    await hass.async_block_till_done()
    assert manager.display.small is True
    assert "regions" not in app.config.template
    assert "layout" not in rule.config.content
    assert entry.subentries["app_salon"].data["layout"] == "title_value"
    assert entry.subentries["notification_door"].data["layout"] == "title_value"

    tell_size(hass, 52, 16)
    await hass.async_block_till_done()
    assert '"regions"' in app.config.template
    assert rule.config.content["layout"] == "title_value"
