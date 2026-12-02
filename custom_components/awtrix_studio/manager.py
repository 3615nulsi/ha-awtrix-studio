"""Per-clock coordination: MQTT subscriptions shared by all apps of a clock."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterable, Mapping, Sequence
from datetime import datetime, timedelta
import logging
from typing import Any

import aiohttp
from homeassistant.components import mqtt
from homeassistant.config_entries import ConfigSubentry
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.event import async_call_later, async_track_time_interval

from .clock_files import ClockFiles
from .const import (
    CONF_APP_NAME,
    CONF_CYCLE_ONLY_ON_SCREEN,
    CONF_HIDE_WHEN_EMPTY,
    CONF_INDICATOR,
    CONF_LAYOUT,
    CONF_LIFETIME,
    CONF_MODE,
    CONF_NOTIFICATION_NAME,
    CONF_PAGE_INTERVAL,
    CONF_TEMPLATE,
    DEFAULT_CYCLE_ONLY_ON_SCREEN,
    DEFAULT_HIDE_WHEN_EMPTY,
    DEFAULT_LIFETIME,
    DEFAULT_PAGE_INTERVAL,
    FIRMWARE_AWTRIX_NG,
    LAYOUTS,
    MODE_SIMPLE,
    SUBENTRY_TYPE_APP,
    SUBENTRY_TYPE_INDICATOR,
    SUBENTRY_TYPE_NOTIFICATION,
)
from .display import CONF_DISPLAY, default_icon
from .drivers import DisplayInfo, FirmwareDriver, LoopState, Screen
from .icons import IconStore
from .live_app import AppConfig, LiveApp, PublishCallback
from .loop import clean_order, desired_loop
from .notifications import NotificationConfig, NotificationRule, config_from_data
from .templates import (
    InvalidSimpleOptionsError,
    build_app_template,
    build_indicator_template,
    fit_to_screen,
    icon_mode,
    icon_names,
)

MANAGED_SUBENTRY_TYPES = (SUBENTRY_TYPE_APP, SUBENTRY_TYPE_INDICATOR)

# How often the screen mirror asks the clock for its screen, while a panel
# is watching. Nothing is requested when no one is.
SCREEN_REFRESH = timedelta(seconds=1)
# How long a "test on the clock" stays before the real content comes back.
TEST_DURATION = 15.0
# How long after an app (re)appears the loop order is checked: AWTRIX puts it
# at the end of the loop.
ORDER_CHECK_DELAY = 2.0
# How often the loop order is checked while one is set, for apps pushed by
# something else.
ORDER_CHECK_INTERVAL = timedelta(seconds=60)
# How long republish requests are gathered before every app is sent again. At
# startup the broker connection, the clock's address and its version arrive
# within a second: one republish covers them all.
REPUBLISH_DELAY = 1.0

_LOGGER = logging.getLogger(__name__)


def subentry_template(
    subentry: ConfigSubentry, firmware: str, small: bool = False
) -> str:
    """Return the template of an app or indicator, generating it in simple mode.

    `small`: the clock said its screen is too low for a layout.
    """
    data = fit_to_screen(subentry.data, small)
    if data.get(CONF_MODE) != MODE_SIMPLE:
        return data[CONF_TEMPLATE]
    try:
        if subentry.subentry_type == SUBENTRY_TYPE_INDICATOR:
            return build_indicator_template(data, firmware)
        return build_app_template(data, firmware)
    except InvalidSimpleOptionsError as err:
        _LOGGER.error("Cannot build %s: %s", subentry.title, err)
        return "{}"


def subentry_topic(driver: FirmwareDriver, subentry: ConfigSubentry) -> str:
    """Return the topic an app or indicator publishes to."""
    if subentry.subentry_type == SUBENTRY_TYPE_INDICATOR:
        return driver.indicator_topic(subentry.data[CONF_INDICATOR])
    return driver.app_topic(subentry.data[CONF_APP_NAME])


def app_config_from_subentry(
    subentry: ConfigSubentry, firmware: str, small: bool = False
) -> AppConfig:
    """Build the engine configuration of an app or indicator.

    `small`: the clock said its screen is too low for a layout.
    """
    data = fit_to_screen(subentry.data, small)
    if subentry.subentry_type == SUBENTRY_TYPE_INDICATOR:
        return AppConfig(
            name=f"indicator{data[CONF_INDICATOR]}",
            template=subentry_template(subentry, firmware, small),
            page_interval=DEFAULT_PAGE_INTERVAL,
            cycle_only_on_screen=True,
            hide_when_empty=True,
            lifetime=0,
            single_page=True,
        )
    simple = data.get(CONF_MODE) == MODE_SIMPLE
    return AppConfig(
        name=data[CONF_APP_NAME],
        template=subentry_template(subentry, firmware, small),
        page_interval=float(data.get(CONF_PAGE_INTERVAL, DEFAULT_PAGE_INTERVAL)),
        cycle_only_on_screen=bool(
            data.get(CONF_CYCLE_ONLY_ON_SCREEN, DEFAULT_CYCLE_ONLY_ON_SCREEN)
        ),
        hide_when_empty=simple
        or bool(data.get(CONF_HIDE_WHEN_EMPTY, DEFAULT_HIDE_WHEN_EMPTY)),
        lifetime=int(data.get(CONF_LIFETIME, DEFAULT_LIFETIME)),
        display=dict(data.get(CONF_DISPLAY) or {}),
        icon=default_icon(data),
        icons=tuple(icon_names(data)) if simple and icon_mode(data) else (),
        icons_inline=(
            firmware == FIRMWARE_AWTRIX_NG and data.get(CONF_LAYOUT) in LAYOUTS
        ),
    )


# hass.data key of the display sizes the clocks told, by MQTT prefix.
DISPLAY_CACHE_KEY = "awtrix_studio_display"


class ClockManager:
    """Own the apps of one clock and the topics they share."""

    def __init__(
        self, hass: HomeAssistant, driver: FirmwareDriver, icons: IconStore
    ) -> None:
        """Initialize the manager."""
        self.hass = hass
        self.driver = driver
        self.icons = icons
        self.files = ClockFiles(hass, driver)
        # Keyed by config subentry id.
        self.apps: dict[str, LiveApp] = {}
        # Notifications, by config subentry id. They are not apps: nothing is
        # kept on the clock, so they stay out of `apps` and of the loop.
        self.notifications: dict[str, NotificationRule] = {}
        self._last_notified: str | None = None
        self._notification_sources: dict[str, dict[str, Any]] = {}
        self._unsubscribers: list[Callable[[], None]] = []
        self._current_app: str | None = None
        self._last_uptime: float | None = None
        self._listeners: list[Callable[[], None]] = []
        self._screen_listeners: list[Callable[[Screen], None]] = []
        self._screen_unsubscribers: list[Callable[[], None]] = []
        self._test_timers: dict[str, CALLBACK_TYPE] = {}
        # What each app was built from, to tell an order change from an edit.
        self._sources: dict[str, tuple[str, dict[str, Any]]] = {}
        # The subentries of the apps, indicators and notifications, to build
        # them again when the clock tells a screen too small for a layout.
        self._subentries: dict[str, ConfigSubentry] = {}
        self._app_topics: set[str] = set()
        self._shown_topics: set[str] = set()
        self._order: list[str] = []
        self._loop: list[str] | None = None
        self._order_timer: CALLBACK_TYPE | None = None
        self._order_lock = asyncio.Lock()
        self._order_pending = False
        self._republish_timer: CALLBACK_TYPE | None = None
        self._stopped = False
        self._online: bool | None = None
        self._capabilities: dict[str, list[str]] | None = None
        # The last size and double-size setting the clock told, kept across
        # reloads of the clock: a reload would otherwise forget them until the
        # retained messages arrive again, and the panel would hide the layouts.
        self._display_cache: dict[str, Any] = hass.data.setdefault(
            DISPLAY_CACHE_KEY, {}
        ).setdefault(driver.prefix, {})
        self._display_size: tuple[int, int] | None = self._display_cache.get("size")
        self._enlarge: bool | None = self._display_cache.get("enlarge")
        # The live app or indicator publishing on each topic.
        self._by_topic: dict[str, LiveApp] = {}
        # Topics whose last payload was too large to send, and why. While a
        # topic is here, the clock's answers are about older payloads.
        self._too_large: dict[str, str] = {}

    @property
    def current_app(self) -> str | None:
        """Return the name of the app the clock is showing, if known."""
        return self._current_app

    @callback
    def async_add_listener(self, listener: Callable[[], None]) -> CALLBACK_TYPE:
        """Call `listener` when an app changes or the clock switches app."""
        self._listeners.append(listener)

        @callback
        def remove() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)

        return remove

    @callback
    def _notify(self) -> None:
        for listener in list(self._listeners):
            listener()

    @callback
    def async_notify_changed(self) -> None:
        """Tell the listeners (the panel) that apps were added or removed."""
        self._notify()

    @property
    def prefix(self) -> str:
        """Return the clock's MQTT prefix."""
        return self.driver.prefix

    @property
    def online(self) -> bool | None:
        """Return whether the clock says it is online (None: it does not say)."""
        return self._online

    @property
    def capabilities(self) -> dict[str, list[str]] | None:
        """Return the effects, overlays and palettes the clock offers, if known."""
        return self._capabilities

    @property
    def display(self) -> DisplayInfo:
        """Return the clock's display size, and how large apps are drawn."""
        if self._display_size is None:
            return DisplayInfo()
        width, height = self._display_size
        # A TC002 draws apps on a half-size grid unless told otherwise.
        scale = 2 if height >= 16 and self._enlarge is not False else 1
        return DisplayInfo(width, height, scale, known=True)

    @property
    def order(self) -> list[str]:
        """Return the app loop order chosen by the user (may be empty)."""
        return list(self._order)

    @property
    def loop(self) -> list[str] | None:
        """Return the app loop as last read from the clock, if known."""
        return list(self._loop) if self._loop is not None else None

    def built_from(self, subentries: Iterable[ConfigSubentry]) -> bool:
        """Return True if the apps were built from exactly these subentries."""
        current = {
            subentry.subentry_id: (subentry.subentry_type, dict(subentry.data))
            for subentry in subentries
            if subentry.subentry_type in MANAGED_SUBENTRY_TYPES
        }
        return current == self._sources

    def notifications_built_from(self, subentries: Iterable[ConfigSubentry]) -> bool:
        """Return True if the notifications were built from these subentries."""
        current = {
            subentry.subentry_id: dict(subentry.data)
            for subentry in subentries
            if subentry.subentry_type == SUBENTRY_TYPE_NOTIFICATION
        }
        return current == self._notification_sources

    @callback
    def add_notification(self, subentry: ConfigSubentry) -> NotificationRule:
        """Create the rule of a notification subentry (not enabled yet)."""
        rule = NotificationRule(
            self.hass,
            self.driver,
            self._notification_config(subentry.data),
            self._notification_publisher(subentry.subentry_id),
        )
        self._subentries[subentry.subentry_id] = subentry
        rule.async_add_listener(self._notify)
        self.notifications[subentry.subentry_id] = rule
        self._notification_sources[subentry.subentry_id] = dict(subentry.data)
        return rule

    def _notification_publisher(self, subentry_id: str) -> PublishCallback:
        """Publish for one notification, remembering which one spoke last.

        The clock's answer on `cmd/notify/result` does not say which
        notification it is about: it is the last one sent.
        """

        async def publish(topic: str, payload: str) -> str | None:
            error = await self.async_publish_raw(topic, payload)
            if error is None and topic == self.driver.notify_topic:
                self._last_notified = subentry_id
            return error

        return publish

    async def _async_prepare_icons(self, names: Sequence[str], inline: bool) -> None:
        """Get the icons of an app ready: downloaded, and stored on the clock."""
        await self.icons.async_prepare(names, None if inline else self.files)

    async def async_publish_raw(self, topic: str, payload: str) -> str | None:
        """Publish a message that is not an app (a notification, a dismissal).

        Icons are resolved and the size is checked like for an app; nothing is
        remembered about the topic. Return why it was not sent, if it was not.
        """
        payload = await self.icons.async_resolve(
            payload, self.files, self.driver, topic
        )
        if (error := self._size_error(topic, payload)) is not None:
            _LOGGER.warning("Not sending to %s: %s", topic, error)
            return error
        try:
            await mqtt.async_publish(self.hass, topic, payload, qos=0, retain=False)
        except HomeAssistantError as err:
            _LOGGER.debug("Could not publish to %s: %s", topic, err)
            return str(err)
        return None

    async def async_sync(self, subentries: Iterable[ConfigSubentry]) -> list[str]:
        """Bring the apps, indicators and notifications in line with the
        subentries, without touching the ones that did not change.

        Return the ids of the new ones: they have no switch yet, and the
        switch starts them. A changed one keeps its object (and its switch).
        """
        subentries = list(subentries)
        added: list[str] = []
        wanted = {
            sub.subentry_id: sub
            for sub in subentries
            if sub.subentry_type in MANAGED_SUBENTRY_TYPES
        }
        for subentry_id in [i for i in self.apps if i not in wanted]:
            app = self.apps.pop(subentry_id)
            await app.async_disable(remove=False)
            await app.async_remove_from_clock()
            await app.async_shutdown()
            self._by_topic.pop(app.topic, None)
            self._app_topics.discard(app.topic)
            self._shown_topics.discard(app.topic)
            self._too_large.pop(app.topic, None)
            self._sources.pop(subentry_id, None)
            self._subentries.pop(subentry_id, None)
        for subentry_id, subentry in wanted.items():
            source = (subentry.subentry_type, dict(subentry.data))
            if subentry_id not in self.apps:
                self.add_app(subentry)
                added.append(subentry_id)
            elif self._sources[subentry_id] != source:
                config = app_config_from_subentry(
                    subentry, self.driver.firmware, self.display.small
                )
                app = self.apps[subentry_id]
                if config.name != app.name:
                    raise ValueError("the name of an app cannot change")
                await app.async_update_config(config)
                self._sources[subentry_id] = source
            self._subentries[subentry_id] = subentry

        wanted_notifications = {
            sub.subentry_id: sub
            for sub in subentries
            if sub.subentry_type == SUBENTRY_TYPE_NOTIFICATION
        }
        stale = [i for i in self.notifications if i not in wanted_notifications]
        for subentry_id in stale:
            rule = self.notifications.pop(subentry_id)
            await rule.async_disable(remove=False)
            await rule.async_remove_from_clock()
            await rule.async_shutdown()
            self._notification_sources.pop(subentry_id, None)
            self._subentries.pop(subentry_id, None)
        for subentry_id, subentry in wanted_notifications.items():
            data = dict(subentry.data)
            if subentry_id not in self.notifications:
                self.add_notification(subentry)
                added.append(subentry_id)
            elif self._notification_sources[subentry_id] != data:
                rule = self.notifications[subentry_id]
                if data[CONF_NOTIFICATION_NAME] != rule.name:
                    raise ValueError("the name of a notification cannot change")
                await rule.async_update_config(self._notification_config(data))
                self._notification_sources[subentry_id] = data
            self._subentries[subentry_id] = subentry
        return added

    def _notification_config(self, data: Mapping[str, Any]) -> NotificationConfig:
        """Read a stored notification, as this clock's screen can show it."""
        return config_from_data(fit_to_screen(data, self.display.small))

    async def _async_refit(self) -> None:
        """Build again what has a layout, now that the screen size changed.

        A layout chosen before the clock told its size is sent as plain text
        on a screen too low for it, and as a layout again on a larger one.
        """
        small = self.display.small
        for subentry_id, subentry in list(self._subentries.items()):
            if not subentry.data.get(CONF_LAYOUT):
                continue
            if (app := self.apps.get(subentry_id)) is not None:
                await app.async_update_config(
                    app_config_from_subentry(subentry, self.driver.firmware, small)
                )
            elif (rule := self.notifications.get(subentry_id)) is not None:
                await rule.async_update_config(self._notification_config(subentry.data))

    @callback
    def add_app(self, subentry: ConfigSubentry) -> LiveApp:
        """Create the live app or indicator for a subentry (not enabled yet)."""
        app = LiveApp(
            self.hass,
            self.driver,
            app_config_from_subentry(
                subentry, self.driver.firmware, self.display.small
            ),
            self._publish,
            topic=subentry_topic(self.driver, subentry),
            prepare=self._async_prepare_icons,
        )
        app.async_set_on_screen(app.name == self._current_app)
        app.async_add_listener(self._notify)
        self.apps[subentry.subentry_id] = app
        self._subentries[subentry.subentry_id] = subentry
        self._sources[subentry.subentry_id] = (
            subentry.subentry_type,
            dict(subentry.data),
        )
        topic = subentry_topic(self.driver, subentry)
        self._by_topic[topic] = app
        if subentry.subentry_type == SUBENTRY_TYPE_APP:
            self._app_topics.add(topic)
        return app

    async def async_start(self) -> None:
        """Subscribe to the clock's topics."""
        if topic := self.driver.current_app_topic:
            self._unsubscribers.append(
                await mqtt.async_subscribe(self.hass, topic, self._on_current_app)
            )
        if topic := self.driver.status_topic:
            self._unsubscribers.append(
                await mqtt.async_subscribe(self.hass, topic, self._on_status)
            )
        if topic := self.driver.online_topic:
            self._unsubscribers.append(
                await mqtt.async_subscribe(self.hass, topic, self._on_online)
            )
        if topic := self.driver.capabilities_topic:
            self._unsubscribers.append(
                await mqtt.async_subscribe(self.hass, topic, self._on_capabilities)
            )
        if topic := self.driver.settings_topic:
            self._unsubscribers.append(
                await mqtt.async_subscribe(self.hass, topic, self._on_settings)
            )
        for topic in self.driver.result_topics:
            self._unsubscribers.append(
                await mqtt.async_subscribe(self.hass, topic, self._on_result)
            )
        if topic := self.driver.error_topic:
            self._unsubscribers.append(
                await mqtt.async_subscribe(self.hass, topic, self._on_error)
            )
        self._unsubscribers.append(
            mqtt.async_subscribe_connection_status(self.hass, self._on_connection)
        )
        self._unsubscribers.append(
            async_track_time_interval(
                self.hass,
                self._async_periodic_order,
                ORDER_CHECK_INTERVAL,
                name=f"awtrix_studio order {self.prefix}",
            )
        )

    async def async_stop(self) -> None:
        """Stop all apps without touching the clock."""
        self._stopped = True
        while self._unsubscribers:
            self._unsubscribers.pop()()
        self._screen_listeners.clear()
        self._stop_screen()
        for cancel in self._test_timers.values():
            cancel()
        self._test_timers.clear()
        if self._order_timer is not None:
            self._order_timer()
            self._order_timer = None
        if self._republish_timer is not None:
            self._republish_timer()
            self._republish_timer = None
        for app in self.apps.values():
            await app.async_shutdown()
        for rule in self.notifications.values():
            await rule.async_shutdown()

    async def async_send(self, message: tuple[str, str] | None) -> None:
        """Publish a (topic, payload) command, if the firmware has one."""
        if message is not None:
            await self._publish(*message)

    async def async_test(
        self, topic: str, payload: str, restore: LiveApp | None
    ) -> str | None:
        """Show a payload for a while, then bring the real content back.

        Return why the payload was not sent, if it was too large: it is then
        not shown, and the app's own content stays on the clock.
        """
        if (error := await self._publish(topic, payload, test=True)) is not None:
            return error
        if cancel := self._test_timers.pop(topic, None):
            cancel()

        async def _restore(_now: datetime) -> None:
            self._test_timers.pop(topic, None)
            if restore is not None and restore.enabled:
                await restore.async_republish()
            else:
                await self._publish(topic, self.driver.remove_payload)

        self._test_timers[topic] = async_call_later(self.hass, TEST_DURATION, _restore)
        return None

    # ---------------------------------------------------------- screen mirror

    async def async_subscribe_screen(
        self, listener: Callable[[Screen], None]
    ) -> CALLBACK_TYPE:
        """Stream the clock's screen to `listener` while subscribed."""
        self._screen_listeners.append(listener)
        if len(self._screen_listeners) == 1:
            await self._async_start_screen()

        @callback
        def remove() -> None:
            if listener in self._screen_listeners:
                self._screen_listeners.remove(listener)
            if not self._screen_listeners:
                self._stop_screen()

        return remove

    async def _async_start_screen(self) -> None:
        topic = self.driver.screen_topic
        if topic is None or self.driver.screen_request() is None:
            return
        self._screen_unsubscribers.append(
            await mqtt.async_subscribe(self.hass, topic, self._on_screen)
        )

        async def _request(_now: datetime | None = None) -> None:
            await self.async_send(self.driver.screen_request())

        self._screen_unsubscribers.append(
            async_track_time_interval(
                self.hass,
                _request,
                SCREEN_REFRESH,
                name=f"awtrix_studio screen {self.prefix}",
            )
        )
        await _request()

    @callback
    def _stop_screen(self) -> None:
        while self._screen_unsubscribers:
            self._screen_unsubscribers.pop()()

    @callback
    def _on_screen(self, msg: mqtt.ReceiveMessage) -> None:
        payload = msg.payload
        if isinstance(payload, bytes):
            payload = payload.decode(errors="replace")
        screen = self.driver.parse_screen(str(payload))
        if screen is None:
            return
        for listener in list(self._screen_listeners):
            listener(screen)

    async def async_republish_all(self) -> None:
        """Publish every enabled app again."""
        # The clock may have lost its apps: they all count as new.
        self._shown_topics.clear()
        for app in self.apps.values():
            await app.async_republish()

    @callback
    def _schedule_republish(self) -> None:
        """Republish every app shortly, once for all requests until then.

        A request made while a republish is running schedules another one, so
        what changed during it is still sent.
        """
        if self._stopped or self._republish_timer is not None:
            return
        self._republish_timer = async_call_later(
            self.hass, REPUBLISH_DELAY, self._async_republish_timer
        )

    async def _async_republish_timer(self, _now: datetime) -> None:
        self._republish_timer = None
        if not self._stopped:
            await self.async_republish_all()

    async def _publish(
        self, topic: str, payload: str, *, test: bool = False
    ) -> str | None:
        """Publish a payload; return why it was not sent if it is too large.

        A test payload never changes what the panel says about the app on
        that topic: the app's own content comes back after it.
        """
        # Icons from the LaMetric gallery are sent inline, nothing is stored
        # on the clock.
        payload = await self.icons.async_resolve(
            payload, self.files, self.driver, topic
        )
        if (error := self._size_error(topic, payload)) is not None:
            if test:
                _LOGGER.warning("Test payload not sent to %s: %s", topic, error)
            else:
                self._set_too_large(topic, error)
            return error
        try:
            await mqtt.async_publish(self.hass, topic, payload, qos=0, retain=False)
        except HomeAssistantError as err:
            _LOGGER.debug("Could not publish to %s: %s", topic, err)
            return None
        if not test and (error := self._too_large.pop(topic, None)) is not None:
            # This one fits; the clock's answer (if it gives one) follows.
            app = self._by_topic.get(topic)
            if app is not None and app.clock_error == error:
                app.async_set_clock_error(None)
        if topic not in self._app_topics:
            return None
        if payload == self.driver.remove_payload:
            self._shown_topics.discard(topic)
        elif topic not in self._shown_topics:
            # The clock added the app at the end of its loop.
            self._shown_topics.add(topic)
            self._schedule_order_check()
        return None

    def _size_error(self, topic: str, payload: str) -> str | None:
        """Return why a message is too large for the clock, if it is.

        AWTRIX NG drops a larger message without a word: its limit counts the
        topic too.
        """
        limit = self.driver.max_payload
        if limit is None:
            return None
        size = len(topic.encode()) + len(payload.encode())
        if size <= limit:
            return None
        return f"message too large: {size} bytes with its topic (limit {limit})"

    @callback
    def _set_too_large(self, topic: str, error: str) -> None:
        """Show on the app why its payload was not sent; warn once per error."""
        app = self._by_topic.get(topic)
        if self._too_large.get(topic) != error:
            name = f"app '{app.name}'" if app is not None else topic
            _LOGGER.warning("Not sending %s to the clock: %s", name, error)
        self._too_large[topic] = error
        if app is not None:
            app.async_set_clock_error(error)

    # ------------------------------------------------------------ loop order

    @callback
    def set_order(self, order: Any, *, initial: bool = False) -> None:
        """Use a new loop order and apply it soon.

        A clock that stores the order itself already has it when Home
        Assistant starts: it is only sent again when the user changes it.
        """
        self._order = clean_order(order)
        self._order_pending = bool(self._order) and not (
            initial and self.driver.keeps_order
        )
        self._schedule_order_check(0)

    def _order_wanted(self) -> bool:
        if not self._order or not self.driver.can_reorder:
            return False
        return self._order_pending or not self.driver.keeps_order

    @callback
    def _schedule_order_check(self, delay: float = ORDER_CHECK_DELAY) -> None:
        if not self._order_wanted():
            return
        if self._order_timer is not None:
            self._order_timer()
        self._order_timer = async_call_later(self.hass, delay, self._async_order_timer)

    async def _async_order_timer(self, _now: datetime) -> None:
        self._order_timer = None
        await self.async_apply_order()

    async def _async_periodic_order(self, _now: datetime) -> None:
        await self.async_apply_order()

    async def async_refresh_loop(self) -> list[str] | None:
        """Read the app loop from the clock; None if it cannot be reached."""
        state = await self._async_read_loop()
        return state.apps if state is not None else None

    async def _async_read_loop(self) -> LoopState | None:
        path = self.driver.loop_path
        if path is None or self.files.address is None:
            return None
        try:
            state = self.driver.parse_loop(await self.files.async_get_text(path))
        except (aiohttp.ClientError, TimeoutError, ValueError) as err:
            _LOGGER.debug("Cannot read the app loop of %s: %s", self.prefix, err)
            return None
        loop = state.apps if state is not None else None
        if loop != self._loop:
            self._loop = loop
            self._notify()
        return state

    async def async_apply_order(self) -> None:
        """Rearrange the clock's loop to follow the chosen order, if needed."""
        if not self._order_wanted():
            return
        async with self._order_lock:
            # The loop is read first: AWTRIX 3 drops the apps a reorder leaves
            # out, and AWTRIX NG needs the apps switched off on the clock.
            state = await self._async_read_loop()
            if state is None:
                return
            if self.driver.keeps_order:
                # Apps that are not there yet keep their place for later.
                wanted = desired_loop(state.apps, self._order, keep_absent=True)
            elif not state.apps:
                return
            else:
                wanted = desired_loop(state.apps, self._order)
                if wanted == state.apps:
                    return
            if not await self._async_send_order(wanted, state.disabled):
                return
            self._order_pending = False
            self._loop = desired_loop(state.apps, self._order)
            self._notify()

    async def _async_send_order(self, order: list[str], disabled: list[str]) -> bool:
        if (message := self.driver.order_message(order, disabled)) is not None:
            await self.async_send(message)
            return True
        if (path := self.driver.reorder_path) is None:
            return False
        try:
            await self.files.async_post_json(path, order)
        except (aiohttp.ClientError, TimeoutError, ValueError) as err:
            _LOGGER.debug("Cannot reorder the apps of %s: %s", self.prefix, err)
            return False
        return True

    @callback
    def _on_current_app(self, msg: mqtt.ReceiveMessage) -> None:
        payload = msg.payload
        if isinstance(payload, bytes):
            payload = payload.decode(errors="replace")
        current = self.driver.parse_current_app(str(payload))
        if current == self._current_app:
            return
        self._current_app = current
        for app in self.apps.values():
            app.async_set_on_screen(app.name == self._current_app)
        self._notify()

    @callback
    def _on_status(self, msg: mqtt.ReceiveMessage) -> None:
        payload = msg.payload
        if isinstance(payload, bytes):
            payload = payload.decode(errors="replace")
        payload = str(payload)
        address = self.driver.parse_address(payload)
        # Animated icons can now be stored on the clock, and the loop order
        # checked.
        republish = address is not None and self.files.set_address(address)
        version = self.driver.parse_version(payload)
        if version is not None and version != self.driver.version:
            # Inline icons depend on the version: send them again in its form.
            self.driver.version = version
            republish = True
        if republish:
            self._schedule_republish()
        uptime = self.driver.parse_uptime(payload)
        if uptime is None:
            return
        rebooted = self._last_uptime is not None and uptime < self._last_uptime
        self._last_uptime = uptime
        if rebooted:
            _LOGGER.debug("Clock %s restarted, publishing apps again", self.prefix)
            # Its icon files may have changed too (e.g. after an update).
            self.files.forget_listing()
            self._schedule_republish()

    @callback
    def _on_capabilities(self, msg: mqtt.ReceiveMessage) -> None:
        payload = msg.payload
        if isinstance(payload, bytes):
            payload = payload.decode(errors="replace")
        capabilities = self.driver.parse_capabilities(str(payload))
        size = self.driver.parse_display_size(str(payload))
        changed = False
        if capabilities is not None and capabilities != self._capabilities:
            self._capabilities = capabilities
            changed = True
        if size is not None and size != self._display_size:
            small = self.display.small
            self._display_size = size
            self._display_cache["size"] = size
            changed = True
            if self.display.small != small:
                self.hass.async_create_task(self._async_refit())
        if changed:
            self._notify()

    @callback
    def _on_settings(self, msg: mqtt.ReceiveMessage) -> None:
        payload = msg.payload
        if isinstance(payload, bytes):
            payload = payload.decode(errors="replace")
        enlarge = self.driver.parse_enlarge(str(payload))
        if enlarge is not None and enlarge != self._enlarge:
            self._enlarge = enlarge
            self._display_cache["enlarge"] = enlarge
            self._notify()

    @callback
    def _on_result(self, msg: mqtt.ReceiveMessage) -> None:
        payload = msg.payload
        if isinstance(payload, bytes):
            payload = payload.decode(errors="replace")
        result = self.driver.parse_result(msg.topic, str(payload))
        if result is None:
            return
        self._set_clock_error(*result)

    @callback
    def _set_clock_error(self, topic: str, error: str | None) -> None:
        """Record the clock's answer on the app publishing to `topic`."""
        if topic == self.driver.notify_topic:
            rule = self.notifications.get(self._last_notified or "")
            if rule is not None:
                if error is not None and error != rule.clock_error:
                    _LOGGER.warning(
                        "The clock refused notification '%s': %s", rule.name, error
                    )
                rule.async_set_clock_error(error)
            return
        if (app := self._by_topic.get(topic)) is None or topic in self._too_large:
            # Not ours, or about an older payload: the last one was not sent.
            return
        if error is not None and error != app.clock_error:
            _LOGGER.warning("The clock refused app '%s': %s", app.name, error)
        app.async_set_clock_error(error)

    @callback
    def _on_error(self, msg: mqtt.ReceiveMessage) -> None:
        """A command refused by the clock, from anyone, over MQTT or HTTP.

        Apps and indicators also get the refusal on their `/result` topic: the
        same text is recorded once and logged once.
        """
        payload = msg.payload
        if isinstance(payload, bytes):
            payload = payload.decode(errors="replace")
        event = self.driver.parse_error(str(payload))
        if event is None:
            return
        topic, error = event
        if topic is not None and topic in self._by_topic:
            self._set_clock_error(topic, error)
        else:
            _LOGGER.debug("The clock %s refused %s: %s", self.prefix, topic, error)

    @callback
    def _on_online(self, msg: mqtt.ReceiveMessage) -> None:
        payload = msg.payload
        if isinstance(payload, bytes):
            payload = payload.decode(errors="replace")
        online = self.driver.parse_online(str(payload))
        if online is None:
            return
        came_back = online and self._online is False
        self._online = online
        if came_back:
            # The clock restarted (or lost its connection) and dropped its apps.
            _LOGGER.debug("Clock %s is back online, publishing apps again", self.prefix)
            self.files.forget_listing()
            self._schedule_republish()

    @callback
    def _on_connection(self, connected: bool) -> None:
        if connected:
            self._schedule_republish()
