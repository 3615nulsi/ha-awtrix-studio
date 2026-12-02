// Awtrix Studio — sidebar panel.
//
// Plain Web Component, no build step and no dependency. Security rules:
// - the DOM is built with createElement/textContent only, never innerHTML;
// - user and clock data are only ever set as text, attribute values or canvas
//   colors (parsed into strict #RRGGBB first);
// - every action goes through admin-only WebSocket commands validated on the
//   server side.

import { addIndicators, clockIcon, drawMatrix, parseColor, renderPage, screenToPixels, setClockIcons, WIDTH, HEIGHT } from "./matrix.js";
import { translator } from "./i18n.js";
import { MAX_STOPS, PRESETS, colorAt, cssGradient, formStops, presetCss, rgbToHex, suggestion } from "./gradients.js";

const PREVIEW_DEBOUNCE = 350;
const MAX_IMPORT_BYTES = 512 * 1024;
const LAMETRIC_THUMB = "https://developer.lametric.com/content/apps/icon_thumbs/";
const ICON_SEARCH_DEBOUNCE = 400;
const MIRROR_STALE_MS = 5000;

// A simple app shows up to MAX_SEGMENTS entities on one line. The form holds
// the one being edited at its top level (so every field works unchanged) and
// all of them in `segments`.
const MAX_SEGMENTS = 5;
const SEGMENT_KEYS = ["entity_id", "label", "label_color", "color", "decimals", "show_unit", "unit", "hide_when_zero", "threshold_1", "color_1",
  "threshold_2", "color_2", "color_mode", "gradient", "_presetTouched", "gradient_min", "gradient_max", "gradient_stops", "font", "align", "attribute"];

// The states of a weather entity, each of which can have its own icon.
const WEATHER_CONDITIONS = ["sunny", "clear-night", "partlycloudy", "cloudy", "fog", "rainy", "pouring", "lightning", "lightning-rainy",
  "snowy", "snowy-rainy", "hail", "windy", "windy-variant", "exceptional"];
// How the icon of a simple app is chosen.
const ICON_MODES = ["fixed", "state", "value"];
const MAX_ICON_STEPS = 20;

// AWTRIX 3 background effects, palettes and weather overlays.
const EFFECTS = ["BrickBreaker", "Checkerboard", "ColorWaves", "Fade", "Fireworks", "LookingEyes", "Matrix", "MovingLine", "Pacifica",
  "PingPong", "Plasma", "PlasmaCloud", "Radar", "Ripple", "Snake", "SwirlIn", "SwirlOut", "TheaterChase", "TwinklingStars"];
const PALETTES = ["Cloud", "Lava", "Ocean", "Forest", "Stripe", "Party", "Heat", "Rainbow"];
const OVERLAYS = ["clear", "snow", "rain", "drizzle", "storm", "thunder", "frost"];
const BUILTIN_APPS = ["Time", "Date", "Temperature", "Humidity", "Battery"];
// Layouts of a simple app on a TC002 (AWTRIX NG), drawn on all 52 × 16 LEDs.
const LAYOUTS = ["value", "title_value", "value_bar", "two_lines", "value_time"];
const NOTIFICATION_LAYOUTS = ["line", "two_lines", "title_value"];
// How AWTRIX NG moves a text too long for its place; "static" is `noScroll`.
const SCROLL_MODES = ["wrap", "static", "loop", "bounce"];
// Fonts a layout offers, all legible on the TC002; the first is the default.
const VALUE_FONTS = ["matrix-chunky8", "matrix-light8", "matrix-chunky8x6", "matrix-light8x6"];
const TEXT_FONTS = ["matrix-light6", "matrix-chunky6"];

/** What drawMatrix needs from a rendered page: its grid and its icons. */
function drawn(rendered) {
  return { width: rendered.width, height: rendered.height, scale: rendered.scale, icon: rendered.icon, icons: rendered.icons };
}

const STARTER_APP_TEMPLATE = `{#- Render a JSON object (one page) or a list of objects
    (pages that alternate). Any key of the AWTRIX custom app API works. -#}
{{ [
  {"text": now().strftime('%H:%M'), "color": "#FFFFFF"},
  {"text": states('sun.sun'), "color": "#FFB74D"}
] | tojson }}`;

const STARTER_INDICATOR_TEMPLATE = `{#- Render {"color": ...} to light the indicator
    (optionally with "blink" or "fade" in ms), or {} to turn it off. -#}
{%- if is_state('sun.sun', 'below_horizon') -%}
{"color": "#FF8C00", "fade": 2000}
{%- else -%}
{}
{%- endif -%}`;

// A template notification renders the firmware's own JSON; on AWTRIX NG the
// notification's name is added for it.
const NOTIFICATION_TEMPLATE = `{#- Render the notification's JSON. Keys: text, icon, color, duration (s), hold, repeat, sound. -#}
{{ {"text": "Door " ~ states('binary_sensor.door'), "color": "#FF8C00", "duration": 10} | tojson }}`;
const NG_NOTIFICATION_TEMPLATE = `{#- Render the notification's JSON. Keys: text, icon, textColor, durationMs, hold, repeat, sound. The name is added for you. -#}
{{ {"text": "Door " ~ states('binary_sensor.door'), "textColor": "#FF8C00", "durationMs": 10000} | tojson }}`;

const NG_STARTER_APP_TEMPLATE = `{#- Render a JSON object (one page) or a list of objects
    (pages that alternate). Any key of the AWTRIX NG pushed app API works;
    unknown keys make the clock refuse the app. -#}
{{ [
  {"text": now().strftime('%H:%M'), "textColor": "#FFFFFF"},
  {"text": states('sun.sun'), "textColor": "#FFB74D"}
] | tojson }}`;

const NG_STARTER_INDICATOR_TEMPLATE = `{#- Render {"color": ...} to light the indicator
    (optionally with "blinkMs" or "fadeMs"), or {} to turn it off. -#}
{%- if is_state('sun.sun', 'below_horizon') -%}
{"color": "#FF8C00", "fadeMs": 2000}
{%- else -%}
{}
{%- endif -%}`;

// ------------------------------------------------------------------ helpers

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "value") el.value = value;
    else if (key === "checked") el.checked = Boolean(value);
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  return append(el, ...children);
}

/** Append children, skipping null, undefined and false (the DOM would show "null"). */
function append(el, ...children) {
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const ICON_PATHS = {
  menu: "M3 6h18M3 12h18M3 18h18",
  back: "M15 18l-6-6 6-6",
  plus: "M12 5v14M5 12h14",
  prev: "M15 18l-6-6 6-6",
  next: "M9 6l6 6-6 6",
  refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  close: "M6 6l12 12M18 6L6 18",
  upload: "M12 16V5M7 10l5-5 5 5M5 20h14",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  reorder: "M7 4v16M4 7l3-3 3 3M17 20V4M14 17l3 3 3-3",
};
function icon(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", ICON_PATHS[name]);
  svg.append(path);
  return svg;
}

function clear(el) {
  while (el.firstChild) el.firstChild.remove();
}

function toHex(value, fallback) {
  return parseColor(value, fallback).toLowerCase();
}

function numberOrEmpty(value) {
  if (value === "" || value === null || value === undefined) return "";
  const n = Number(value);
  return Number.isFinite(n) ? n : "";
}

/** The loop as it will look: like `desired_loop` on the server, plus hidden Studio apps. */
function arrangedLoop(loop, order, studio) {
  const current = loop || [];
  const known = new Set([...current, ...studio]);
  const result = order.filter((name) => known.has(name));
  const placed = new Set(result);
  current.forEach((name, index) => {
    if (placed.has(name)) return;
    let position = 0;
    for (let i = index - 1; i >= 0; i--) {
      if (placed.has(current[i])) { position = result.indexOf(current[i]) + 1; break; }
    }
    result.splice(position, 0, name);
    placed.add(name);
  });
  studio.filter((name) => !placed.has(name)).sort().forEach((name) => result.push(name));
  return result;
}

function unsubscribe(promise) {
  if (promise) promise.then((unsub) => unsub()).catch(() => {});
}

const STYLE = `
[hidden] { display: none !important; }
:host { display: block; min-height: 100%; background: var(--primary-background-color, #f4f5f7);
  color: var(--primary-text-color, #1f2328); font-family: var(--ha-font-family-body, Roboto, system-ui, sans-serif); }
* { box-sizing: border-box; }
.toolbar { height: 56px; display: flex; align-items: center; gap: 8px; padding: 0 12px;
  background: var(--app-header-background-color, var(--primary-color, #03a9f4));
  color: var(--app-header-text-color, #fff); position: sticky; top: 0; z-index: 2; }
.toolbar h1 { margin: 0 8px; font-size: 20px; font-weight: 400; flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.toolbar select { font: inherit; font-size: 14px; padding: 6px 10px; border-radius: 8px; border: none; max-width: 50vw; }
.icon { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
.icon-btn { width: 44px; height: 44px; border: none; background: none; color: inherit; border-radius: 50%; display: inline-flex;
  align-items: center; justify-content: center; cursor: pointer; }
.icon-btn:hover { background: rgba(127,127,127,.15); }
main { max-width: 1240px; margin: 0 auto; padding: 20px 16px 48px; display: flex; flex-direction: column; gap: 20px; }
.card { background: var(--card-background-color, #fff); border: 1px solid var(--divider-color, #e3e5e8);
  border-radius: var(--ha-card-border-radius, 12px); }
.pad { padding: 18px; }
h2 { margin: 0; font-size: 17px; font-weight: 500; }
.muted { color: var(--secondary-text-color, #5f6368); font-size: 13px; }
.row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.between { justify-content: space-between; }
.btn { font: inherit; font-size: 14px; font-weight: 500; padding: 8px 14px; min-height: 40px; border-radius: 20px; cursor: pointer;
  border: 1px solid var(--divider-color, #c4c7cc); background: var(--card-background-color, #fff); color: var(--primary-text-color, #1f2328);
  display: inline-flex; align-items: center; gap: 6px; }
.btn:hover { filter: brightness(.96); }
.btn.primary { background: var(--primary-color, #0277bd); border-color: transparent; color: var(--text-primary-color, #fff); }
.btn.danger { color: var(--error-color, #db4437); }
.btn.small { min-height: 34px; padding: 6px 12px; font-size: 13px; }
.btn[disabled] { opacity: .5; cursor: default; }
.screen { background: #0b0b0d; border-radius: 12px; padding: 12px; display: inline-flex; box-shadow: inset 0 0 0 2px #26262b; max-width: 100%; overflow: hidden; }
.screen canvas { display: block; max-width: 100%; height: auto !important; image-rendering: pixelated; }
.live { display: flex; flex-wrap: wrap; gap: 24px; align-items: center; }
.live-info { flex: 1 1 260px; display: flex; flex-direction: column; gap: 12px; }
dl { margin: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 20px; }
dt { color: var(--secondary-text-color, #5f6368); font-size: 13px; }
dd { margin: 2px 0 0; font-weight: 500; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 14px; }
.app { padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.app.current { border-color: var(--primary-color, #0277bd); }
.app .screen { padding: 8px; justify-content: center; }
.app.dim .screen { opacity: .45; }
.name { font-family: var(--ha-font-family-code, "Roboto Mono", monospace); font-weight: 500; }
.chip { font-size: 12px; padding: 3px 9px; border-radius: 10px; background: rgba(127,127,127,.15); }
.chip.simple { background: rgba(46,125,50,.15); }
.chip.template { background: rgba(94,53,177,.15); }
.status { font-size: 13px; font-weight: 500; }
.status.ok { color: var(--success-color, #2e7d32); }
.status.screen-on { color: var(--primary-color, #0277bd); }
.status.error { color: var(--error-color, #db4437); }
.switch { width: 40px; height: 24px; border-radius: 12px; border: none; padding: 3px; cursor: pointer; flex: none;
  background: var(--disabled-color, #9aa0a6); display: flex; justify-content: flex-start; }
.switch[aria-checked="true"] { background: var(--primary-color, #0277bd); justify-content: flex-end; }
.switch span { width: 18px; height: 18px; border-radius: 50%; background: #fff; display: block; }
.indicators { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 12px; }
.indicator { padding: 14px; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
.indicator .grow { flex: 1 1 140px; min-width: 0; }
.indicator.free { border-style: dashed; }
.swatch { width: 26px; height: 26px; border-radius: 6px; flex: none; background: #26262b; }
.editor { display: flex; flex-wrap: wrap; gap: 20px; align-items: flex-start; }
.editor > .form { flex: 1 1 520px; min-width: 0; display: flex; flex-direction: column; gap: 16px; }
.editor > .preview { flex: 1 1 420px; min-width: 0; display: flex; flex-direction: column; gap: 16px; }
.tabs { display: inline-flex; border: 1px solid var(--divider-color, #c4c7cc); border-radius: 20px; overflow: hidden; align-self: flex-start; }
.tabs button { font: inherit; font-size: 14px; font-weight: 500; padding: 8px 18px; border: none; background: none; color: inherit; cursor: pointer; min-height: 40px; }
.tabs button[aria-selected="true"] { background: rgba(3,169,244,.18); color: var(--primary-color, #0277bd); }
.segment-tabs { max-width: 100%; overflow-x: auto; }
.segment-tabs button { white-space: nowrap; max-width: 180px; overflow: hidden; text-overflow: ellipsis; }
.fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 18px; }
.field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.field.wide { grid-column: 1 / -1; }
.section-title { grid-column: 1 / -1; margin: 10px 0 0; padding-top: 18px; border-top: 1px solid var(--divider-color, #e3e5e8); font-size: 16px; font-weight: 600; }
.section-title.first { margin: 0; padding-top: 0; border-top: 0; }
.field label, .field .label { font-size: 14px; font-weight: 500; }
.field input[type=text], .field input[type=number], .field select, .field textarea {
  font: inherit; font-size: 15px; padding: 9px 11px; border-radius: 8px; width: 100%;
  border: 1px solid var(--divider-color, #c4c7cc); background: var(--card-background-color, #fff); color: var(--primary-text-color, #1f2328); }
.field textarea { font-family: var(--ha-font-family-code, "Roboto Mono", monospace); font-size: 13px; line-height: 1.55; min-height: 280px; resize: vertical; }
.field input[type=color] { width: 56px; height: 38px; padding: 2px; border-radius: 8px; border: 1px solid var(--divider-color, #c4c7cc); background: none; }
.check { display: flex; gap: 10px; align-items: flex-start; font-size: 15px; }
.check input { width: 20px; height: 20px; margin: 1px 0 0; flex: none; }
.error-text { color: var(--error-color, #db4437); font-size: 13px; min-height: 0; }
fieldset { border: 1px solid var(--divider-color, #e3e5e8); border-radius: 10px; padding: 12px 14px; margin: 0; display: flex; flex-direction: column; gap: 10px; }
legend { font-size: 14px; font-weight: 500; padding: 0 6px; }
pre { margin: 0; padding: 12px; border-radius: 8px; font-family: var(--ha-font-family-code, "Roboto Mono", monospace); font-size: 12px; line-height: 1.5;
  white-space: pre-wrap; word-break: break-word; max-height: 260px; overflow: auto; background: rgba(127,127,127,.1); }
.pills { display: flex; gap: 6px; flex-wrap: wrap; }
.pill { font-size: 12px; padding: 4px 10px; border-radius: 12px; background: rgba(127,127,127,.15); }
.pill.active { background: var(--primary-color, #0277bd); color: var(--text-primary-color, #fff); }
.banner { padding: 12px 16px; border-radius: 10px; background: rgba(219,68,55,.12); color: var(--error-color, #db4437); }
.entity-picker { position: relative; }
.entity-host ha-entity-picker { display: block; width: 100%; }
.entity-list { position: absolute; z-index: 5; left: 0; right: 0; top: 100%; margin: 4px 0 0; padding: 4px; list-style: none; max-height: 280px; overflow: auto;
  background: var(--card-background-color, #fff); border: 1px solid var(--divider-color, #c4c7cc); border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,.25); }
.entity-list li { display: flex; flex-direction: column; gap: 1px; padding: 7px 10px; border-radius: 8px; cursor: pointer; }
.entity-list li.active, .entity-list li:hover { background: rgba(127,127,127,.16); }
.entity-name { font-size: 14px; }
.entity-id { font-size: 12px; }
.notifications { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 12px; }
.notification { display: flex; align-items: center; gap: 12px; padding: 12px 14px; }
.notification .grow { min-width: 0; overflow-wrap: anywhere; }
.notification > :not(.grow) { flex: none; }
.field textarea.short { min-height: 84px; font-family: inherit; font-size: 15px; }
.banner.ok { background: rgba(67,160,71,.14); color: var(--success-color, #43a047); }
.picker.confirm { width: min(420px, 100%); padding: 20px; display: flex; flex-direction: column; gap: 16px; }
.feedback { font-size: 13px; color: var(--secondary-text-color, #5f6368); min-height: 18px; }
.color-body { display: flex; flex-direction: column; gap: 12px; }
.gradient-editor { display: flex; flex-direction: column; gap: 12px; }
.presets { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.preset { font: inherit; font-size: 13px; text-align: left; display: flex; flex-direction: column; gap: 6px; padding: 8px; cursor: pointer;
  border-radius: 10px; border: 1px solid var(--divider-color, #c4c7cc); background: var(--card-background-color, #fff); color: inherit; }
.preset[aria-checked="true"] { border-color: var(--primary-color, #0277bd); box-shadow: 0 0 0 1px var(--primary-color, #0277bd); }
.preset-swatch { height: 14px; border-radius: 7px; display: block; }
.preset-swatch.custom { background: repeating-linear-gradient(45deg, rgba(127,127,127,.25) 0 6px, rgba(127,127,127,.08) 6px 12px); }
.stops { display: flex; flex-direction: column; gap: 8px; }
.stop { flex-wrap: nowrap; }
.field .stop input.stop-value { width: 120px; flex: 0 0 120px; font: inherit; font-size: 15px; padding: 8px 10px; border-radius: 8px;
  border: 1px solid var(--divider-color, #c4c7cc); background: var(--card-background-color, #fff); color: inherit; }
.field .stop input[type=color] { width: 56px; height: 38px; padding: 2px; border-radius: 8px; border: 1px solid var(--divider-color, #c4c7cc); background: none; }
.gradient-track { position: relative; height: 22px; margin: 4px 11px 0; }
.gradient-bar { position: absolute; inset: 4px 0; border-radius: 7px; }
.gradient-bar.empty { background: rgba(127,127,127,.15); }
.gradient-marker { position: absolute; top: 0; width: 22px; height: 22px; margin-left: -11px; border-radius: 50%;
  border: 3px solid var(--card-background-color, #fff); box-shadow: 0 0 0 1px rgba(0,0,0,.35); }
.transfer { display: flex; flex-direction: column; gap: 14px; }
.pick-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px 16px; }
.pick { align-items: center; }
.export-output, .transfer textarea { font-family: var(--ha-font-family-code, "Roboto Mono", monospace); font-size: 13px; padding: 10px; border-radius: 8px; width: 100%;
  border: 1px solid var(--divider-color, #c4c7cc); background: var(--card-background-color, #fff); color: inherit; resize: vertical; min-height: 120px; }
.import-list { display: flex; flex-direction: column; gap: 10px; }
.import-item { display: flex; flex-direction: column; gap: 10px; }
.import-item.dim { opacity: .6; }
.import-item .field { max-width: 360px; }
.import-item input[type=text], .import-item select { font: inherit; font-size: 15px; padding: 8px 10px; border-radius: 8px;
  border: 1px solid var(--divider-color, #c4c7cc); background: var(--card-background-color, #fff); color: inherit; }
.warn { font-size: 13px; color: var(--warning-color, #b26a00); }
.notice { color: var(--success-color, #2e7d32); }
details summary { cursor: pointer; font-size: 13px; }
details pre { margin-top: 8px; }
.icon-row { flex-wrap: nowrap; }
.icon-row input { flex: 1; min-width: 0; }
.icon-rules { display: grid; gap: 10px; margin-top: 8px; }
.icon-rules .rows { display: grid; gap: 6px; }
.icon-rule { flex-wrap: nowrap; align-items: center; }
.icon-rule > input { flex: 1; min-width: 0; }
.icon-rule .rule-state { flex: none; width: 12em; overflow-wrap: anywhere; }
.icon-rule .rule-min { flex: none; width: 7em; }
.icon-rules .sub { font-size: 13px; font-weight: 500; }
.icon-preview { width: 38px; height: 38px; flex: none; border-radius: 6px; image-rendering: pixelated; background: #0b0b0d; }
.picker-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.45); z-index: 10; display: flex; align-items: center; justify-content: center; padding: 16px; }
.picker { background: var(--card-background-color, #fff); color: var(--primary-text-color, #1f2328); border-radius: 14px; width: min(760px, 100%);
  max-height: min(720px, 100%); display: flex; flex-direction: column; gap: 12px; padding: 18px; box-shadow: 0 12px 40px rgba(0,0,0,.35); }
.picker-search { font: inherit; font-size: 15px; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--divider-color, #c4c7cc);
  background: var(--card-background-color, #fff); color: inherit; }
.picker-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 8px; overflow: auto; min-height: 120px; }
.picker-item { font: inherit; display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 10px 6px; border-radius: 10px; cursor: pointer;
  border: 1px solid var(--divider-color, #e3e5e8); background: none; color: inherit; min-width: 0; }
.picker-item:hover, .picker-item:focus-visible { border-color: var(--primary-color, #0277bd); }
.picker-item img { width: 32px; height: 32px; image-rendering: pixelated; background: #0b0b0d; border-radius: 4px; }
.picker-name { font-size: 12px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.picker-id { font-size: 11px; }
.display-group { border: 1px solid var(--divider-color, #e3e5e8); border-radius: 10px; padding: 10px 12px; }
.display-group summary { font-size: 14px; font-weight: 500; }
.display-group[open] summary { margin-bottom: 12px; }
.order-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.order-item { display: flex; align-items: center; gap: 10px; padding: 6px 8px 6px 12px; border-radius: 10px; cursor: grab;
  border: 1px solid var(--divider-color, #e3e5e8); background: var(--card-background-color, #fff); }
.order-item.dragging { opacity: .4; }
.order-item.absent .name { color: var(--secondary-text-color, #5f6368); }
.order-item .grip { color: var(--secondary-text-color, #5f6368); font-size: 18px; line-height: 1; }
.order-item .grow { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.order-pos { width: 22px; text-align: right; font-variant-numeric: tabular-nums; }
.icon-btn.small { width: 36px; height: 36px; }
.icon-btn[disabled] { opacity: .3; cursor: default; }
@media (max-width: 600px) { .fields { grid-template-columns: minmax(0, 1fr); } dl { grid-template-columns: minmax(0, 1fr); } }
`;

// -------------------------------------------------------------------- panel

class AwtrixStudioPanel extends HTMLElement {
  constructor() {
    super();
    this._hass = null;
    this._ready = false;
    this._clocks = [];
    this._entryId = null;
    this._snapshot = null;
    this._view = { name: "overview" };
    this._cards = new Map();
    this._structure = "";
    this._screen = { pixels: null, at: 0 };
    this._subs = {};
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    this._nativePickers?.forEach((picker) => { if (picker.isConnected) picker.hass = hass; else this._nativePickers.delete(picker); });
    if (first && this.isConnected) this._init();
  }

  get hass() {
    return this._hass;
  }

  set narrow(value) {
    this._narrow = value;
    if (this._menuButton) this._menuButton.hidden = !value;
  }

  set route(_value) {}
  set panel(_value) {}

  connectedCallback() {
    if (!this._hass) return;
    if (!this._ready) this._init();
    else this._resume();
  }

  disconnectedCallback() {
    Object.keys(this._subs).forEach((key) => this._stop(key));
    clearInterval(this._cycleTimer);
    clearTimeout(this._previewTimer);
  }

  // ---------------------------------------------------------------- setup

  async _init() {
    this._ready = true;
    this.t = translator(this._hass.locale?.language || this._hass.language);
    const root = this.shadowRoot || this.attachShadow({ mode: "open" });
    clear(root);
    root.append(h("style", {}, STYLE));

    this._menuButton = h("button", { class: "icon-btn", "aria-label": this.t("menu"), onClick: () => this._toggleMenu() }, icon("menu"));
    this._menuButton.hidden = !this._narrow;
    this._backButton = h("button", { class: "icon-btn", "aria-label": this.t("back"), onClick: () => this._back() }, icon("back"));
    this._backButton.hidden = true;
    this._title = h("h1", {}, this.t("title"));
    this._clockSelect = h("select", { "aria-label": this.t("clock"), onChange: (e) => this._selectClock(e.target.value) });
    root.append(h("div", { class: "toolbar" }, this._menuButton, this._backButton, this._title, this._clockSelect));
    this._main = h("main");
    root.append(this._main);

    try {
      this._clocks = await this._hass.callWS({ type: "awtrix_studio/clocks" });
    } catch (err) {
      this._clocks = [];
      this._banner(this.t("errors.request_failed", { detail: err.message || err.code || "" }));
    }
    clear(this._clockSelect);
    this._clocks.forEach((clock) => this._clockSelect.append(h("option", { value: clock.entry_id }, `${clock.title} · ${clock.firmware.toUpperCase()}`)));
    this._clockSelect.hidden = this._clocks.length < 2;

    if (!this._clocks.length) {
      clear(this._main);
      this._main.append(h("div", { class: "card pad" }, this.t("no_clock")));
      return;
    }
    let saved = null;
    try { saved = window.localStorage.getItem("awtrix_studio.clock"); } catch (_err) { saved = null; }
    const initial = this._clocks.find((c) => c.entry_id === saved) || this._clocks.find((c) => c.loaded) || this._clocks[0];
    this._selectClock(initial.entry_id);
  }

  _resume() {
    if (this._entryId) {
      this._subscribeSnapshot();
      if (this._view.name === "overview") this._subscribeScreen();
      else this._refreshPreview();
    }
  }

  _toggleMenu() {
    this.dispatchEvent(new Event("hass-toggle-menu", { bubbles: true, composed: true }));
  }

  _selectClock(entryId) {
    this._entryId = entryId;
    this._clockSelect.value = entryId;
    try { window.localStorage.setItem("awtrix_studio.clock", entryId); } catch (_err) { /* private mode */ }
    this._snapshot = null;
    this._structure = "";
    this._screen = { pixels: null, at: 0 };
    // What the previous clock was sending must stop: its screen would keep
    // drawing over the new one.
    this._stop("screen");
    this._stop("preview");
    this._showOverview();
    this._subscribeSnapshot();
  }

  // -------------------------------------------------------- subscriptions

  _stop(key) {
    unsubscribe(this._subs[key]);
    delete this._subs[key];
  }

  _subscribe(key, message, callback) {
    this._stop(key);
    // An event of a clock that was left behind (still in flight) is ignored.
    const entryId = message.entry_id;
    this._subs[key] = this._hass.connection.subscribeMessage((event) => {
      if (entryId === undefined || entryId === this._entryId) callback(event);
    }, message);
    this._subs[key].catch((err) => {
      if (key !== "screen") this._banner(this.t("errors.request_failed", { detail: err.message || err.code || "" }));
    });
  }

  _subscribeSnapshot() {
    this._subscribe("snapshot", { type: "awtrix_studio/subscribe", entry_id: this._entryId }, (snapshot) => {
      const layouts = this._layoutsAvailable();
      this._snapshot = snapshot;
      this._setClockIcons(snapshot);
      if (this._view.name === "overview") this._updateOverview();
      // The clock tells its display size after the form was drawn: show the
      // layouts as soon as it does (the form keeps what was typed).
      else if (this._view.name === "edit" && this._view.kind !== "indicator" && layouts !== this._layoutsAvailable()) this._renderFields();
    });
  }

  _subscribeScreen() {
    if (!this._snapshot?.features?.screen) return;
    this._subscribe("screen", { type: "awtrix_studio/screen", entry_id: this._entryId }, (event) => {
      const width = Number.isInteger(event.width) ? event.width : WIDTH;
      const height = Number.isInteger(event.height) ? event.height : HEIGHT;
      this._screen = { pixels: screenToPixels(event.pixels, width, height), width, height, at: Date.now() };
      this._drawMirror();
      if (this._view.name === "edit" && this._previewTab === "real") this._drawPreview();
    });
  }

  async _call(message) {
    try {
      return await this._hass.callWS({ entry_id: this._entryId, ...message });
    } catch (err) {
      this._banner(this.t("errors.request_failed", { detail: err.message || err.code || "" }));
      return null;
    }
  }

  /** A confirmation inside the panel (instead of the browser's own dialog). */
  _confirm(text, okLabel = this.t("continue"), danger = false) {
    return new Promise((resolve) => {
      const done = (value) => {
        backdrop.remove();
        resolve(value);
      };
      const ok = h("button", { class: `btn ${danger ? "danger" : "primary"}`, type: "button", onClick: () => done(true) }, okLabel);
      const cancel = h("button", { class: "btn", type: "button", onClick: () => done(false) }, this.t("cancel"));
      const dialog = h("div", { class: "picker confirm", role: "alertdialog", "aria-modal": "true", "aria-label": text },
        h("div", {}, text), h("div", { class: "row" }, ok, cancel));
      const backdrop = h("div", { class: "picker-backdrop", onClick: (e) => { if (e.target === backdrop) done(false); } }, dialog);
      backdrop.addEventListener("keydown", (e) => { if (e.key === "Escape") done(false); });
      this.shadowRoot.append(backdrop);
      cancel.focus();
    });
  }

  /** A short confirmation after an action (the page keeps working under it). */
  _toast(text) {
    if (!this._main) return;
    const toast = h("div", { class: "banner ok", role: "status" }, text);
    this._main.prepend(toast);
    setTimeout(() => toast.remove(), 4000);
  }

  _isDirty() {
    return this._view.name === "edit" && this._baseline !== undefined && JSON.stringify(this._form) !== this._baseline;
  }

  /** Leave the editor, asking first when something was changed. */
  async _leaveEditor() {
    if (this._isDirty() && !(await this._confirm(this.t("discard_confirm"), this.t("discard"), true))) return;
    this._showOverview();
  }

  _back() {
    if (this._view.name === "edit") this._leaveEditor();
    else this._showOverview();
  }

  _banner(text) {
    if (!this._main) return;
    const banner = h("div", { class: "banner", role: "alert" }, text);
    this._main.prepend(banner);
    setTimeout(() => banner.remove(), 8000);
  }

  // ------------------------------------------------------------- overview

  _showOverview() {
    this._closeIconPicker();
    this._view = { name: "overview" };
    this._stop("preview");
    clearInterval(this._cycleTimer);
    this._backButton.hidden = true;
    this._title.textContent = this.t("title");
    this._clockSelect.hidden = this._clocks.length < 2;
    this._structure = "";
    this._cards = new Map();
    clear(this._main);

    this._mirrorCanvas = h("canvas", { role: "img", "aria-label": this.t("live_mirror") });
    this._mirrorCaption = h("span", { class: "muted" }, this.t("live_waiting"));
    this._currentApp = h("dd", {}, "—");
    this._rotation = h("dd", {}, "—");
    this._navRow = h("div", { class: "row" },
      h("button", { class: "btn", onClick: () => this._call({ type: "awtrix_studio/navigate", forward: false }) }, icon("prev"), this.t("previous_app")),
      h("button", { class: "btn", onClick: () => this._call({ type: "awtrix_studio/navigate", forward: true }) }, this.t("next_app"), icon("next")),
      h("button", { class: "btn", onClick: () => this._call({ type: "awtrix_studio/republish" }) }, icon("refresh"), this.t("republish")),
    );
    this._notLoaded = h("div", { class: "banner" }, this.t("not_loaded"));
    this._notLoaded.hidden = true;

    this._grid = h("div", { class: "grid" });
    this._indicatorRow = h("div", { class: "indicators" });
    this._address = h("a", { target: "_blank", rel: "noopener noreferrer" });
    this._addressRow = h("div", { hidden: true }, h("dt", {}, this.t("clock_address")), h("dd", {}, this._address));
    this._notificationList = h("div", { class: "notifications" });
    this._notificationSection = h("section", { class: "notification-section", hidden: true },
      h("div", { class: "row between" },
        h("h2", {}, this.t("notifications")),
        h("button", { class: "btn primary", onClick: () => this._openEditor("notification", null) }, icon("plus"), this.t("add_notification"))),
      this._notificationList);

    this._main.append(
      this._notLoaded,
      h("section", { class: "card pad live", "aria-label": this.t("live_title") },
        h("div", { class: "row", style: "flex-direction:column;align-items:flex-start;gap:8px" },
          h("div", { class: "screen" }, this._mirrorCanvas), this._mirrorCaption),
        h("div", { class: "live-info" },
          h("h2", {}, this.t("live_title")),
          h("dl", {}, h("div", {}, h("dt", {}, this.t("current_app")), this._currentApp),
            h("div", {}, h("dt", {}, this.t("in_rotation")), this._rotation),
            this._addressRow),
          this._navRow)),
      h("section", { class: "row between" },
        h("h2", {}, this.t("apps")),
        h("div", { class: "row" },
          h("button", { class: "btn", onClick: () => this._openOrder() }, icon("reorder"), this.t("reorder")),
          h("button", { class: "btn", onClick: () => this._openImport() }, icon("upload"), this.t("import")),
          h("button", { class: "btn", onClick: () => this._openExport() }, icon("download"), this.t("export")),
          h("button", { class: "btn primary", onClick: () => this._openEditor("app", null) }, icon("plus"), this.t("add_app")))),
      this._grid,
      h("h2", {}, this.t("indicators")),
      this._indicatorRow,
      this._notificationSection,
    );
    this._drawMirror();
    if (this._snapshot) this._updateOverview();
  }

  _items(kind) {
    return (this._snapshot?.items || []).filter((item) => item.kind === kind);
  }

  _indicatorPages() {
    const pages = {};
    this._items("indicator").forEach((item) => {
      if (item.enabled && item.pages.length) pages[item.data.indicator] = item.pages[0];
    });
    return pages;
  }

  _updateOverview() {
    const snapshot = this._snapshot;
    if (!snapshot || this._view.name !== "overview") return;
    this._notLoaded.hidden = snapshot.loaded;
    this._navRow.hidden = !snapshot.features?.navigate;
    if (!this._subs.screen && snapshot.features?.screen) this._subscribeScreen();

    const apps = this._items("app");
    this._currentApp.textContent = snapshot.current_app || this.t("unknown");
    // Only a plain IPv4 address becomes a link, opened in a new tab.
    const address = /^\d{1,3}(\.\d{1,3}){3}$/.test(snapshot.address || "") ? snapshot.address : "";
    this._addressRow.hidden = !address;
    if (address) {
      this._address.href = `http://${address}`;
      this._address.textContent = address;
    }
    this._rotation.textContent = `${apps.filter((a) => a.enabled && a.pages.length).length} / ${apps.length}`;

    const structure = snapshot.items.map((i) => `${i.subentry_id}:${i.kind}:${i.data.mode}`).join("|") + `#${(snapshot.order || []).join("|")}`;
    if (structure !== this._structure) {
      this._structure = structure;
      this._buildCards(apps);
      this._buildIndicators();
    }
    apps.forEach((item) => this._updateCard(item));
    this._updateIndicators();
    this._updateNotifications();
    this._drawMirror();
  }

  /** The notifications of the clock: small, so they are rebuilt on every update. */
  _updateNotifications() {
    const supported = Boolean(this._snapshot?.features?.notifications);
    this._notificationSection.hidden = !supported;
    if (!supported) return;
    clear(this._notificationList);
    const items = this._items("notification");
    if (!items.length) this._notificationList.append(h("div", { class: "muted" }, this.t("notifications_none")));
    items.forEach((item) => {
      const d = item.data;
      let status = this.t("notification_waiting");
      if (item.error) status = `${this.t("notification_error")} ${item.error}`;
      else if (item.active) status = this.t("notification_active");
      else if (item.last_sent) status = this.t("notification_last_sent", { time: new Date(item.last_sent).toLocaleTimeString() });
      if (!item.enabled) status = this.t("disabled");
      const toggle = h("button", { class: "switch", role: "switch", "aria-checked": item.enabled ? "true" : "false",
        "aria-label": this.t("enable", { name: d.notification_name }),
        onClick: () => this._call({ type: "awtrix_studio/enable", subentry_id: item.subentry_id, enabled: !item.enabled }) }, h("span"));
      this._notificationList.append(h("div", { class: "card notification" },
        h("div", { class: "grow" }, h("strong", {}, d.notification_name),
          h("div", { class: "muted" }, `${d.trigger_entity_id} → ${d.trigger_state}`),
          h("div", { class: "muted" }, status)),
        toggle,
        h("button", { class: "btn small", onClick: () => this._openEditor("notification", item.subentry_id) }, this.t("edit"))));
    });
  }

  _buildCards(apps) {
    clear(this._grid);
    this._cards = new Map();
    // Cards follow the loop order; apps it does not name come last.
    const order = this._snapshot?.order || [];
    const rank = (item) => { const i = order.indexOf(item.data.app_name); return i < 0 ? Infinity : i; };
    apps
      .slice()
      .sort((a, b) => rank(a) - rank(b) || a.data.app_name.localeCompare(b.data.app_name))
      .forEach((item) => {
        const name = item.data.app_name;
        const canvas = h("canvas", { role: "img", "aria-label": this.t("thumbnail", { name }) });
        const toggle = h("button", { class: "switch", role: "switch", "aria-label": this.t("enable", { name }),
          onClick: () => this._call({ type: "awtrix_studio/enable", subentry_id: item.subentry_id, enabled: !this._findItem(item.subentry_id)?.enabled }) },
          h("span"));
        const status = h("span", { class: "status" });
        const show = h("button", { class: "btn small", onClick: () => this._call({ type: "awtrix_studio/show", app_name: name }) }, this.t("show_now"));
        const root = h("article", { class: "card app" },
          h("div", { class: "screen" }, canvas),
          h("div", { class: "row between" },
            h("div", { class: "row" }, h("span", { class: "name" }, name),
              h("span", { class: `chip ${item.data.mode}` }, this.t(item.data.mode))),
            toggle),
          h("div", { class: "row between" }, status,
            h("div", { class: "row" }, show,
              h("button", { class: "btn small", onClick: () => this._openEditor("app", item.subentry_id) }, this.t("edit")))));
        this._cards.set(item.subentry_id, { root, canvas, toggle, status, show });
        this._grid.append(root);
      });
  }

  _updateCard(item) {
    const card = this._cards.get(item.subentry_id);
    if (!card) return;
    const page = item.pages[item.page_index] || item.pages[0];
    const grid = this._appGrid();
    const rendered = renderPage(page, grid);
    drawMatrix(card.canvas, rendered.pixels, { ...this._cells(6, grid.width * grid.scale), gap: 1, ...drawn(rendered) });
    card.toggle.setAttribute("aria-checked", item.enabled ? "true" : "false");
    const visible = item.enabled && item.pages.length > 0;
    card.root.classList.toggle("dim", !visible);
    card.root.classList.toggle("current", item.on_screen);
    card.show.disabled = !visible;
    let text, kind = "";
    if (!item.enabled) text = this.t("disabled");
    else if (item.error) { text = this.t("failing"); kind = "error"; }
    else if (item.clock_error) { text = this.t("clock_refused"); kind = "error"; }
    else if (!item.pages.length) text = this.t("hidden");
    else if (item.on_screen) { text = `${this.t("on_screen")}${item.pages.length > 1 ? " · " + this.t("pages_n", { n: item.pages.length }) : ""}`; kind = "screen-on"; }
    else { text = `${this.t("visible")}${item.pages.length > 1 ? " · " + this.t("pages_n", { n: item.pages.length }) : ""}`; kind = "ok"; }
    card.status.textContent = text;
    card.status.className = `status ${kind}`;
    if (item.error || item.clock_error) card.status.title = item.error || item.clock_error; else card.status.removeAttribute("title");
  }

  _buildIndicators() {
    clear(this._indicatorRow);
    this._indicatorCards = new Map();
    ["1", "2", "3"].forEach((n) => {
      const item = this._items("indicator").find((i) => i.data.indicator === n);
      if (!item) {
        this._indicatorRow.append(h("div", { class: "card indicator free" }, h("span", { class: "swatch" }),
          h("div", { class: "row between grow" },
            h("div", {}, h("strong", {}, this.t("indicator_n", { n })), h("div", { class: "muted" }, this.t("indicator_free"))),
            h("button", { class: "btn small", onClick: () => this._openEditor("indicator", null, n) }, this.t("configure")))));
        return;
      }
      const swatch = h("span", { class: "swatch" });
      const state = h("div", { class: "muted" });
      const toggle = h("button", { class: "switch", role: "switch", "aria-label": this.t("enable", { name: this.t("indicator_n", { n }) }),
        onClick: () => this._call({ type: "awtrix_studio/enable", subentry_id: item.subentry_id, enabled: !this._findItem(item.subentry_id)?.enabled }) }, h("span"));
      this._indicatorRow.append(h("div", { class: "card indicator" }, swatch,
        h("div", { class: "grow" }, h("strong", {}, this.t("indicator_n", { n })), state),
        toggle,
        h("button", { class: "btn small", onClick: () => this._openEditor("indicator", item.subentry_id) }, this.t("edit"))));
      this._indicatorCards.set(item.subentry_id, { swatch, state, toggle });
    });
  }

  _updateIndicators() {
    this._items("indicator").forEach((item) => {
      const card = this._indicatorCards?.get(item.subentry_id);
      if (!card) return;
      const page = item.pages[0];
      const lit = item.enabled && page && page.color !== undefined && parseColor(page.color, "#000000") !== "#000000";
      card.swatch.style.background = lit ? parseColor(page.color) : "";
      card.state.textContent = `${this.t(item.data.mode)} · ${!item.enabled ? this.t("disabled") : lit ? this.t("lit") : this.t("off")}`;
      card.toggle.setAttribute("aria-checked", item.enabled ? "true" : "false");
    });
  }

  /** The grid apps are drawn on, and how many LEDs each of its pixels lights. */
  _appGrid() {
    const display = this._snapshot?.display || {};
    const scale = display.scale || 1;
    return {
      width: display.width ? Math.floor(display.width / scale) : WIDTH,
      height: display.height ? Math.floor(display.height / scale) : HEIGHT,
      scale,
    };
  }

  /** Cell and gap sizes giving a display `leds` wide about the room of a 32-LED one. */
  _cells(cell, leds) {
    const gap = cell > 8 ? 2 : 1;
    if (leds <= WIDTH) return { cell, gap };
    return { cell: Math.max(2, Math.floor(((cell + gap) * WIDTH) / leds) - 1), gap: 1 };
  }

  _isNG() {
    return this._snapshot?.firmware === "awtrix_ng";
  }

  _findItem(subentryId) {
    return (this._snapshot?.items || []).find((i) => i.subentry_id === subentryId);
  }

  _simulatedScreen() {
    const snapshot = this._snapshot;
    const current = this._items("app").find((a) => a.on_screen && a.pages.length);
    const grid = this._appGrid();
    const rendered = renderPage(current ? current.pages[current.page_index] || current.pages[0] : null, grid);
    addIndicators(rendered.pixels, this._indicatorPages(), rendered.width, rendered.height);
    return snapshot ? rendered : { pixels: new Array(grid.width * grid.height).fill(null), ...grid };
  }

  _drawMirror() {
    if (!this._mirrorCanvas) return;
    const fresh = this._screen.pixels && Date.now() - this._screen.at < MIRROR_STALE_MS;
    if (fresh) {
      // A large screen (TC002, 52 × 16) gets smaller cells to fit.
      drawMatrix(this._mirrorCanvas, this._screen.pixels, { ...this._cells(12, this._screen.width), glow: true,
        width: this._screen.width, height: this._screen.height });
      this._mirrorCaption.textContent = this.t("live_mirror");
    } else {
      const rendered = this._simulatedScreen();
      const grid = this._appGrid();
      drawMatrix(this._mirrorCanvas, rendered.pixels, { ...this._cells(12, grid.width * grid.scale), glow: true, ...drawn(rendered) });
      this._mirrorCaption.textContent = this._snapshot?.features?.screen ? this.t("live_waiting") : this.t("simulated_note");
    }
  }

  // ------------------------------------------------------ export / import

  _openPage(name, title) {
    this._view = { name };
    this._stop("screen");
    this._stop("preview");
    clearInterval(this._cycleTimer);
    this._backButton.hidden = false;
    this._clockSelect.hidden = true;
    this._title.textContent = title;
    clear(this._main);
  }

  _itemLabel(item) {
    if (item.kind === "notification") return item.data.notification_name;
    return item.kind === "app" ? item.data.app_name : this.t("indicator_n", { n: item.data.indicator });
  }

  _openExport(preselected) {
    this._openPage("export", this.t("export_title"));
    const items = [...this._items("app"), ...this._items("indicator"), ...this._items("notification")];
    const selected = new Set(preselected || items.map((i) => i.subentry_id));
    const feedback = h("div", { class: "feedback", role: "status" });
    const output = h("textarea", { class: "export-output", readonly: true, rows: 10, spellcheck: "false", "aria-label": this.t("export_content") });
    output.hidden = true;
    const list = h("div", { class: "pick-list" });
    const boxes = [];
    items.forEach((item) => {
      const box = h("input", { type: "checkbox", checked: selected.has(item.subentry_id),
        onChange: (e) => { if (e.target.checked) selected.add(item.subentry_id); else selected.delete(item.subentry_id); } });
      boxes.push([box, item]);
      list.append(h("label", { class: "check pick" }, box,
        h("span", { class: "name" }, this._itemLabel(item)),
        h("span", { class: `chip ${item.data.mode}` }, this.t(item.data.mode))));
    });
    const setAll = (value) => boxes.forEach(([box, item]) => {
      box.checked = value;
      if (value) selected.add(item.subentry_id); else selected.delete(item.subentry_id);
    });

    const fetchDocument = async () => {
      if (!selected.size) { feedback.textContent = this.t("export_none"); return null; }
      const ids = items.filter((i) => selected.has(i.subentry_id)).map((i) => i.subentry_id);
      const doc = await this._call({ type: "awtrix_studio/export", subentry_ids: ids });
      if (!doc) return null;
      const text = JSON.stringify(doc, null, 2);
      output.value = text;
      const single = ids.length === 1 ? this._itemLabel(items.find((i) => i.subentry_id === ids[0])) : this._snapshot?.prefix || "clock";
      return { text, name: `awtrix-studio-${String(single).replace(/[^A-Za-z0-9_-]+/g, "_")}.json`, count: ids.length };
    };
    const download = async () => {
      const result = await fetchDocument();
      if (!result) return;
      const url = URL.createObjectURL(new Blob([result.text], { type: "application/json" }));
      const link = h("a", { href: url, download: result.name, hidden: true });
      this.shadowRoot.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      feedback.textContent = this.t("export_downloaded", { n: result.count });
    };
    const copy = async () => {
      const result = await fetchDocument();
      if (!result) return;
      try {
        await navigator.clipboard.writeText(result.text);
        feedback.textContent = this.t("export_copied", { n: result.count });
      } catch (_err) {
        // No clipboard access (insecure context, some apps): let the user copy.
        output.hidden = false;
        output.focus();
        output.select();
        feedback.textContent = this.t("export_copy_manual");
      }
    };

    this._main.append(h("section", { class: "card pad transfer" },
      h("h2", {}, this.t("export_title")),
      h("div", { class: "muted" }, this.t("export_help")),
      items.length ? h("div", { class: "row" },
        h("button", { class: "btn small", onClick: () => setAll(true) }, this.t("select_all")),
        h("button", { class: "btn small", onClick: () => setAll(false) }, this.t("select_none"))) : "",
      items.length ? list : h("div", { class: "muted" }, this.t("export_empty")),
      h("div", { class: "row" },
        h("button", { class: "btn primary", onClick: download, disabled: !items.length }, icon("download"), this.t("export_download")),
        h("button", { class: "btn", onClick: copy, disabled: !items.length }, this.t("export_copy")),
        h("button", { class: "btn", onClick: () => this._showOverview() }, this.t("cancel"))),
      feedback, output));
  }

  _openImport() {
    this._openPage("import", this.t("import_title"));
    this._import = { document: null, choices: null, plans: [] };
    const fileInput = h("input", { type: "file", accept: ".json,application/json", id: "import-file",
      onChange: async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        if (file.size > MAX_IMPORT_BYTES) { this._importError("too_big"); return; }
        paste.value = await file.text();
        this._analyze(paste.value);
      } });
    const paste = h("textarea", { id: "import-paste", rows: 6, spellcheck: "false", placeholder: this.t("import_paste_placeholder") });
    this._importStatus = h("div", { class: "status", role: "status" });
    this._importList = h("div", { class: "import-list" });
    this._importButton = h("button", { class: "btn primary", onClick: () => this._runImport(), hidden: true }, this.t("import"));
    this._main.append(
      h("section", { class: "card pad transfer" },
        h("h2", {}, this.t("import_title")),
        h("div", { class: "muted" }, this.t("import_help")),
        h("div", { class: "field" }, h("label", { for: "import-file" }, this.t("import_file")), fileInput),
        h("div", { class: "field" }, h("label", { for: "import-paste" }, this.t("import_paste")), paste),
        h("div", { class: "row" },
          h("button", { class: "btn", onClick: () => this._analyze(paste.value) }, this.t("import_analyze")),
          h("button", { class: "btn", onClick: () => this._showOverview() }, this.t("cancel"))),
        this._importStatus),
      this._importList,
      h("div", { class: "row" }, this._importButton));
  }

  _importError(key) {
    this._importStatus.textContent = this.t(`import_errors.${key}`);
    this._importStatus.className = "status error";
    clear(this._importList);
    this._importButton.hidden = true;
  }

  async _analyze(text) {
    if (!text || !text.trim()) { this._importError("empty"); return; }
    if (text.length > MAX_IMPORT_BYTES) { this._importError("too_big"); return; }
    let document;
    try { document = JSON.parse(text); } catch (_err) { this._importError("not_json"); return; }
    if (!document || typeof document !== "object" || Array.isArray(document)) { this._importError("not_an_export"); return; }
    this._import = { document, choices: null, plans: [] };
    await this._planImport();
  }

  async _planImport() {
    const { document, choices } = this._import;
    const message = { type: "awtrix_studio/import", document, dry_run: true };
    if (choices) message.choices = choices;
    const result = await this._call(message);
    if (!result) return;
    if (result.error) { this._importError(result.error); return; }
    this._import.plans = result.items;
    if (!choices) this._import.choices = result.items.map((p) => ({ action: p.error ? "skip" : p.action, target: p.target || "" }));
    this._renderImportPlans();
  }

  _renderImportPlans() {
    const { plans, choices } = this._import;
    clear(this._importList);
    plans.forEach((plan, index) => this._importList.append(this._importRow(plan, choices[index])));
    const count = plans.filter((p) => p.action !== "skip" && !p.error).length;
    this._importStatus.textContent = this.t("import_ready", { n: count, total: plans.length });
    this._importStatus.className = "status ok";
    this._importButton.hidden = false;
    this._importButton.disabled = count === 0;
    this._importButton.textContent = this.t("import_n", { n: count });
  }

  _importRow(plan, choice) {
    const replan = () => {
      clearTimeout(this._importTimer);
      this._importTimer = setTimeout(() => this._planImport(), 300);
    };
    const invalid = plan.kind === null || (plan.error && !["app_name_exists", "indicator_in_use"].includes(plan.error));
    const include = h("input", { type: "checkbox", checked: choice.action !== "skip", disabled: invalid,
      "aria-label": this.t("import_include", { name: plan.name || "?" }),
      onChange: (e) => { choice.action = e.target.checked ? "add" : "skip"; replan(); } });
    const title = h("div", { class: "row" }, include,
      h("span", { class: "name" }, plan.kind === "indicator" ? this.t("indicator_n", { n: plan.name }) : plan.name || "?"),
      plan.mode ? h("span", { class: `chip ${plan.mode}` }, this.t(plan.mode)) : "",
      plan.kind ? h("span", { class: "chip" }, this.t(`kind_${plan.kind}`)) : "");
    const row = h("div", { class: `card pad import-item${choice.action === "skip" ? " dim" : ""}` }, title);

    if (!invalid && choice.action !== "skip") {
      let target;
      if (plan.kind !== "indicator") {
        target = h("input", { type: "text", value: choice.target, maxlength: 32, spellcheck: "false",
          onInput: (e) => { choice.target = e.target.value; if (choice.action === "replace") choice.action = "add"; replan(); } });
      } else {
        target = h("select", { onChange: (e) => { choice.target = e.target.value; choice.action = "add"; replan(); } },
          ...["1", "2", "3"].map((n) => h("option", { value: n }, this.t(`indicator_${n}`))));
        target.value = choice.target;
      }
      row.append(h("div", { class: "field" }, h("label", {}, this.t(plan.kind !== "indicator" ? "import_as" : "import_on")), target));
      const taken = plan.error === "app_name_exists" || plan.error === "indicator_in_use" || choice.action === "replace";
      if (taken) {
        row.append(h("label", { class: "check" },
          h("input", { type: "checkbox", checked: choice.action === "replace",
            onChange: (e) => { choice.action = e.target.checked ? "replace" : "add"; replan(); } }),
          h("span", {}, this.t({ app: "import_replace_app", notification: "import_replace_notification", indicator: "import_replace_indicator" }[plan.kind]))));
      }
    }
    if (plan.error && !(choice.action === "replace" && plan.replaces)) {
      row.append(h("div", { class: "error-text" }, this.t(`errors.${plan.error}`) + (plan.detail ? ` ${plan.detail}` : "")));
    }
    if (plan.replaces && choice.action === "replace") row.append(h("div", { class: "muted" }, this.t("import_will_replace")));
    if (plan.warnings.includes("other_firmware")) row.append(h("div", { class: "warn" }, this.t("import_other_firmware")));
    if (plan.warnings.includes("layout_dropped")) row.append(h("div", { class: "warn" }, this.t("import_layout_dropped")));
    if (plan.missing_entities.length) {
      row.append(h("div", { class: "warn" }, this.t("import_missing", { list: plan.missing_entities.join(", ") })));
    }
    if (plan.template) {
      row.append(h("details", {}, h("summary", {}, this.t("import_show_template")), h("pre", {}, plan.template)));
    }
    return row;
  }

  async _runImport() {
    const { document, choices } = this._import;
    this._importButton.disabled = true;
    const result = await this._call({ type: "awtrix_studio/import", document, choices });
    if (!result) { this._importButton.disabled = false; return; }
    if (result.error) { this._importError(result.error); return; }
    this._showOverview();
    this._main.prepend(h("div", { class: "card pad notice", role: "status" }, this.t("import_done", { n: result.imported })));
  }

  // ----------------------------------------------------------- loop order

  async _openOrder() {
    this._openPage("order", this.t("order_title"));
    const studio = this._items("app").map((i) => i.data.app_name);
    const status = h("div", { class: "muted", role: "status" }, this.t("order_loading"));
    const list = h("ol", { class: "order-list", "aria-label": this.t("order_title") });
    const feedback = h("div", { class: "feedback", role: "status" });
    const save = h("button", { class: "btn primary", disabled: true }, this.t("save"));
    this._main.append(h("section", { class: "card pad transfer" },
      h("h2", {}, this.t("order_title")),
      h("div", { class: "muted" }, this.t("order_help")),
      status, list,
      h("div", { class: "row" }, save, h("button", { class: "btn", onClick: () => this._showOverview() }, this.t("cancel"))),
      feedback));

    const result = await this._call({ type: "awtrix_studio/loop" });
    if (this._view.name !== "order") return;
    const loop = result ? result.loop : null;
    const inLoop = new Set(loop || []);
    let names = arrangedLoop(loop, this._snapshot?.order || [], studio);
    status.textContent = loop ? "" : this.t("order_unreachable");
    status.hidden = Boolean(loop);

    const kind = (name) => (studio.includes(name) ? "studio" : BUILTIN_APPS.includes(name) ? "builtin" : "other");
    const label = (name) => (kind(name) === "builtin" ? this.t(`builtin_apps.${name}`) : name);
    let dragged = null;
    const move = (from, to) => {
      if (to < 0 || to >= names.length || from === to) return;
      const [name] = names.splice(from, 1);
      names.splice(to, 0, name);
      save.disabled = false;
      feedback.textContent = "";
      render();
      const button = list.children[to]?.querySelector(from < to ? "[data-dir=down]" : "[data-dir=up]");
      if (button && !button.disabled) button.focus();
    };
    const render = () => {
      clear(list);
      names.forEach((name, index) => {
        const item = h("li", { class: `order-item${loop && !inLoop.has(name) ? " absent" : ""}`, draggable: "true" },
          h("span", { class: "grip", "aria-hidden": "true" }, "⋮⋮"),
          h("span", { class: "muted order-pos" }, String(index + 1)),
          h("div", { class: "grow" },
            h("span", { class: "name" }, label(name)),
            h("span", { class: `chip${kind(name) === "studio" ? " simple" : ""}` }, this.t(`order_${kind(name)}`)),
            loop && !inLoop.has(name) ? h("span", { class: "muted" }, this.t("order_not_in_loop")) : null),
          h("button", { class: "icon-btn small", "data-dir": "up", disabled: index === 0, "aria-label": this.t("move_up", { name: label(name) }),
            onClick: () => move(index, index - 1) }, icon("up")),
          h("button", { class: "icon-btn small", "data-dir": "down", disabled: index === names.length - 1,
            "aria-label": this.t("move_down", { name: label(name) }), onClick: () => move(index, index + 1) }, icon("down")));
        item.addEventListener("dragstart", (e) => { dragged = index; item.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; });
        item.addEventListener("dragend", () => { dragged = null; item.classList.remove("dragging"); });
        item.addEventListener("dragover", (e) => { if (dragged !== null) e.preventDefault(); });
        item.addEventListener("drop", (e) => { e.preventDefault(); if (dragged !== null) move(dragged, index); });
        list.append(item);
      });
    };
    render();
    save.addEventListener("click", async () => {
      save.disabled = true;
      const response = await this._call({ type: "awtrix_studio/order", order: names });
      if (!response) { save.disabled = false; return; }
      names = arrangedLoop(loop, response.order, studio);
      feedback.textContent = this.t("order_saved");
    });
  }

  // --------------------------------------------------------------- editor

  _openEditor(kind, subentryId, presetIndicator) {
    const item = subentryId ? this._findItem(subentryId) : null;
    this._stateOther = false;
    this._view = { name: "edit", kind, subentryId, item };
    this._previewTab = "sim";
    this._preview = { pages: [], error: null, template: null };
    this._pageIndex = 0;
    this._stop("screen");
    this._backButton.hidden = false;
    this._clockSelect.hidden = true;
    this._form = this._initialForm(kind, item, presetIndicator);
    if (kind === "app") this._title.textContent = item ? `${this.t("edit_app")} ${item.data.app_name}` : this.t("new_app");
    else if (kind === "notification") this._title.textContent = item ? `${this.t("edit_notification")} ${item.data.notification_name}` : this.t("new_notification");
    else this._title.textContent = item ? this.t("edit_indicator", { n: item.data.indicator }) : this.t("new_indicator");
    this._renderEditor();
    this._baseline = JSON.stringify(this._form);
    this._refreshPreview();
  }

  _initialForm(kind, item, presetIndicator) {
    const d = item ? item.data : {};
    if (kind !== "indicator") {
      const segments = [d, ...(Array.isArray(d.segments) ? d.segments : [])].map((s) => this._segmentForm(s));
      const notification = kind === "notification" ? {
        notification_name: d.notification_name || "",
        trigger_entity_id: d.trigger_entity_id || "",
        trigger_state: d.trigger_state || "on",
        dismiss_on_clear: d.dismiss_on_clear ?? true,
        cooldown: d.cooldown ?? 0,
        duration: d.duration ?? 10,
        repeat: d.repeat ?? 0,
        hold: d.hold ?? false,
        stack: d.stack ?? true,
        sound: d.sound || "",
      } : {};
      return {
        mode: d.mode || "simple",
        app_name: d.app_name || "",
        ...notification,
        ...segments[0],
        segments,
        segment: 0,
        separator: typeof d.separator === "string" ? d.separator : " ",
        icon: d.icon || "",
        icon_mode: d.icon_mode || (d.icon_states && Object.keys(d.icon_states).length ? "state" : "fixed"),
        icon_entity_id: d.icon_entity_id || "",
        icon_states: { ...(d.icon_states || {}) },
        icon_steps: (d.icon_steps || []).map((step) => ({ min: String(step.min), icon: step.icon || "" })),
        // A new notification gets a layout only on a clock known to be large
        // enough: one chosen before the size is told may not fit.
        layout: d.layout || (kind === "notification" && this._layoutsAvailable() && this._snapshot?.display?.known ? "line" : ""),
        value_font: d.value_font || VALUE_FONTS[0],
        text_font: d.text_font || TEXT_FONTS[0],
        progress: d.progress ?? false,
        progress_entity: d.progress_entity || "",
        progress_min: d.progress_min ?? 0,
        progress_max: d.progress_max ?? 100,
        progress_same_color: !d.progress_color,
        progress_color: toHex(d.progress_color, "#4FC3F7"),
        progress_bg: toHex(d.progress_bg, "#2E2E2E"),
        template: d.template || this._starterTemplate(kind),
        page_interval: d.page_interval ?? 1.5,
        cycle_only_on_screen: d.cycle_only_on_screen ?? true,
        hide_when_empty: d.hide_when_empty ?? true,
        lifetime: d.lifetime ?? 0,
        display: this._displayForm(d.display || {}),
      };
    }
    const used = this._items("indicator").map((i) => i.data.indicator);
    const free = ["1", "2", "3"].filter((n) => !used.includes(n));
    return {
      mode: d.mode || "simple",
      indicator: d.indicator || presetIndicator || free[0] || "1",
      entity_id: d.entity_id || "",
      active_state: d.active_state || "on",
      color: toHex(d.color, "#FF8C00"),
      effect: d.effect || "none",
      effect_interval: d.effect_interval ?? 1000,
      color_mode: d.color_mode || "state",
      ...this._gradientForm(d),
      template: d.template || (this._isNG() ? NG_STARTER_INDICATOR_TEMPLATE : STARTER_INDICATOR_TEMPLATE),
    };
  }

  /** The fields of one entity of a simple app. */
  _segmentForm(d) {
    return {
      entity_id: d.entity_id || "",
      attribute: d.attribute || "",
      label: d.label || "",
      // Empty: the label takes the value's color.
      label_color: d.label_color ? toHex(d.label_color, "#FFFFFF") : "",
      font: d.font || "",
      align: d.align || "",
      color: toHex(d.color, "#FFFFFF"),
      decimals: d.decimals ?? "",
      show_unit: d.show_unit ?? true,
      unit: d.unit || "",
      hide_when_zero: d.hide_when_zero ?? false,
      threshold_1: d.threshold_1 ?? "",
      color_1: toHex(d.color_1, "#FFB74D"),
      threshold_2: d.threshold_2 ?? "",
      color_2: toHex(d.color_2, "#FF6B5B"),
      color_mode: d.color_mode || (d.threshold_1 != null || d.threshold_2 != null ? "steps" : "fixed"),
      ...this._gradientForm(d),
    };
  }

  /** Store the entity being edited back into the list. */
  _syncSegment() {
    const f = this._form;
    SEGMENT_KEYS.forEach((key) => { f.segments[f.segment][key] = f[key]; });
  }

  _selectSegment(index) {
    const f = this._form;
    this._syncSegment();
    f.segment = index;
    SEGMENT_KEYS.forEach((key) => { f[key] = f.segments[index][key]; });
    this._renderFields();
  }

  _addSegment() {
    this._syncSegment();
    this._form.segments.push(this._segmentForm({}));
    this._selectSegment(this._form.segments.length - 1);
    this._fieldsBox.querySelector("#f-entity_id")?.focus();
    this._schedulePreview();
  }

  _removeSegment() {
    const f = this._form;
    f.segments.splice(f.segment, 1);
    const index = Math.min(f.segment, f.segments.length - 1);
    f.segment = index;
    SEGMENT_KEYS.forEach((key) => { f[key] = f.segments[index][key]; });
    this._renderFields();
    this._schedulePreview();
  }

  _gradientForm(d) {
    return {
      gradient: d.gradient || "high_bad",
      _presetTouched: Boolean(d.gradient),
      gradient_min: d.gradient_min ?? "",
      gradient_max: d.gradient_max ?? "",
      gradient_stops: (d.gradient_stops || []).map((stop) => ({ value: stop.value, color: toHex(stop.color, "#FFFFFF") })),
    };
  }

  _displayForm(d) {
    const settings = d.effectSettings || {};
    return {
      duration: d.duration ?? "",
      repeat: d.repeat ?? "",
      scrollSpeed: d.scrollSpeed ?? "",
      noScroll: d.noScroll ?? false,
      scrollMode: d.noScroll ? "static" : d.scrollMode || "wrap",
      paletteSpeed: d.paletteSpeed ?? "",
      paletteSpan: d.paletteSpan ?? "",
      pushIcon: String(d.pushIcon ?? 0),
      textCase: String(d.textCase ?? 0),
      center: d.center ?? true,
      topText: d.topText ?? false,
      textOffset: d.textOffset ?? "",
      style: d.rainbow ? "rainbow" : d.gradient ? "gradient" : d.blinkText ? "blink" : d.fadeText ? "fade" : "none",
      gradient_from: toHex(d.gradient?.[0], "#FF0000"),
      gradient_to: toHex(d.gradient?.[1], "#0000FF"),
      style_interval: d.blinkText ?? d.fadeText ?? 500,
      background_on: d.background !== undefined,
      background: toHex(d.background, "#000000"),
      effect: d.effect || "",
      effect_speed: settings.speed ?? "",
      effect_palette: settings.palette || "",
      effect_blend: settings.blend === undefined ? "" : String(settings.blend),
      overlay: d.overlay || "",
      lifetimeMode: String(d.lifetimeMode ?? 0),
      save: d.save ?? false,
    };
  }

  /** AWTRIX keys of the display options; the server drops the defaults. */
  _displayPayload() {
    const d = this._form.display;
    const out = {
      duration: numberOrEmpty(d.duration), repeat: numberOrEmpty(d.repeat), scrollSpeed: numberOrEmpty(d.scrollSpeed),
      noScroll: this._isNG() ? d.scrollMode === "static" : d.noScroll, pushIcon: Number(d.pushIcon), textCase: Number(d.textCase), center: d.center, topText: d.topText,
      textOffset: numberOrEmpty(d.textOffset), lifetimeMode: Number(d.lifetimeMode), save: d.save,
    };
    if (d.style === "rainbow") out.rainbow = true;
    else if (d.style === "gradient") out.gradient = [d.gradient_from, d.gradient_to];
    else if (d.style === "blink") out.blinkText = numberOrEmpty(d.style_interval);
    else if (d.style === "fade") out.fadeText = numberOrEmpty(d.style_interval);
    if (d.background_on) out.background = d.background;
    if (d.effect) {
      out.effect = d.effect;
      const settings = {};
      if (numberOrEmpty(d.effect_speed) !== "") settings.speed = numberOrEmpty(d.effect_speed);
      if (d.effect_palette.trim()) settings.palette = d.effect_palette.trim();
      if (d.effect_blend !== "") settings.blend = d.effect_blend === "true";
      out.effectSettings = settings;
    }
    if (d.overlay) out.overlay = d.overlay;
    // Options only AWTRIX NG has.
    if (this._isNG() && ["loop", "bounce"].includes(d.scrollMode)) out.scrollMode = d.scrollMode;
    if (this._paletteMoves()) {
      out.paletteSpeed = numberOrEmpty(d.paletteSpeed);
      out.paletteSpan = numberOrEmpty(d.paletteSpan);
    }
    return out;
  }

  /** Whether the app may have a palette to move: AWTRIX NG, a palette text style, an effect, or a template. */
  _paletteMoves() {
    const d = this._form.display;
    return this._isNG() && (this._form.mode === "template" || d.style === "rainbow" || d.style === "gradient" || Boolean(d.effect));
  }

  _progressPayload() {
    const f = this._form;
    if (!f.progress && f.layout !== "value_bar") return { progress: false };
    const payload = { progress: true, progress_entity: f.progress_entity.trim(), progress_min: numberOrEmpty(f.progress_min),
      progress_max: numberOrEmpty(f.progress_max), progress_bg: f.progress_bg };
    if (!f.progress_same_color) payload.progress_color = f.progress_color;
    return payload;
  }

  _gradientPayload(f = this._form) {
    if (f.color_mode !== "gradient") return { color_mode: f.color_mode };
    if (f.gradient === "custom") {
      return { color_mode: "gradient", gradient: "custom",
        gradient_stops: f.gradient_stops.map((stop) => ({ value: numberOrEmpty(stop.value), color: stop.color })) };
    }
    return { color_mode: "gradient", gradient: f.gradient, gradient_min: numberOrEmpty(f.gradient_min), gradient_max: numberOrEmpty(f.gradient_max) };
  }

  _segmentPayload(s) {
    return { entity_id: s.entity_id, attribute: s.attribute, label: s.label, label_color: s.label_color, font: s.font, align: s.align, color: s.color, decimals: numberOrEmpty(s.decimals),
      show_unit: s.show_unit, unit: s.unit, hide_when_zero: s.hide_when_zero,
      threshold_1: numberOrEmpty(s.threshold_1), color_1: s.color_1, threshold_2: numberOrEmpty(s.threshold_2), color_2: s.color_2,
      ...this._gradientPayload(s) };
  }

  _payload() {
    const f = this._form;
    const { kind } = this._view;
    if (kind === "notification") return this._notificationPayload();
    if (kind === "app" && f.mode === "simple") {
      this._syncSegment();
      const [first, ...next] = f.segments.map((s) => this._segmentPayload(s));
      return { mode: "simple", app_name: f.app_name, ...first, segments: next, separator: f.separator, icon: f.icon, ...this._iconRulesPayload(),
        layout: f.layout, value_font: f.value_font, text_font: f.text_font, ...this._progressPayload(), display: this._displayPayload() };
    }
    if (kind === "app") {
      return { mode: "template", app_name: f.app_name, template: f.template, icon: f.icon, page_interval: numberOrEmpty(f.page_interval),
        cycle_only_on_screen: f.cycle_only_on_screen, hide_when_empty: f.hide_when_empty, lifetime: numberOrEmpty(f.lifetime),
        display: this._displayPayload() };
    }
    if (f.mode === "simple") {
      return { mode: "simple", indicator: f.indicator, entity_id: f.entity_id, active_state: f.active_state, color: f.color,
        effect: f.effect, effect_interval: numberOrEmpty(f.effect_interval), ...this._gradientPayload() };
    }
    return { mode: "template", indicator: f.indicator, template: f.template };
  }

  _starterTemplate(kind) {
    if (kind === "notification") return this._isNG() ? NG_NOTIFICATION_TEMPLATE : NOTIFICATION_TEMPLATE;
    return this._isNG() ? NG_STARTER_APP_TEMPLATE : STARTER_APP_TEMPLATE;
  }

  /** A notification: what triggers it, and the app-like content to show. */
  _notificationPayload() {
    const f = this._form;
    const base = { notification_name: f.notification_name, trigger_entity_id: f.trigger_entity_id, trigger_state: f.trigger_state,
      dismiss_on_clear: f.dismiss_on_clear, cooldown: Number(f.cooldown) || 0 };
    if (f.mode === "template") return { mode: "template", ...base, template: f.template };
    this._syncSegment();
    const [first, ...next] = f.segments.map((s) => this._segmentPayload(s));
    return { mode: "simple", ...base, ...first, segments: next, icon: f.icon, layout: f.layout === "line" && !this._layoutsAvailable() ? "" : f.layout,
      duration: Number(f.duration), repeat: Number(f.repeat), hold: f.hold, stack: f.stack, sound: f.sound };
  }

  _sectionTitle(key, first = false) {
    return h("h3", { class: `section-title${first ? " first" : ""}` }, this.t(key));
  }

  /** What triggers a notification: a section of the form, not a block of its own. */
  _notificationTriggerFields() {
    const parts = [this._sectionTitle("notification_trigger", true)];
    if (!this._view.item) {
      parts.push(this._field("notification_name", this.t("notification_name"),
        this._input("notification_name", "text", { maxlength: 32, spellcheck: "false" }), this.t("notification_name_help"), true));
    }
    parts.push(
      this._field("trigger_entity_id", this.t("trigger_entity"), this._entityPicker("trigger_entity_id", this.t("entity_placeholder"), () => this._triggerEntityChanged()), this.t("trigger_entity_help"), true),
      this._field("trigger_state", this.t("trigger_state"), this._triggerStateControl(), this.t("trigger_state_help")),
      this._check("dismiss_on_clear", this.t("dismiss_on_clear"), this.t("dismiss_on_clear_help")),
      this._field("cooldown", this.t("notification_cooldown"), this._input("cooldown", "number", { min: 0, max: 1440, step: 1 }), this.t("notification_cooldown_help")));
    return parts;
  }

  /** The states an entity can be in, to offer instead of making the user type one. */
  _stateOptions(entityId) {
    const state = this._hass.states[entityId];
    if (!state) return [];
    const common = {
      binary_sensor: ["on", "off"], input_boolean: ["on", "off"], switch: ["on", "off"], light: ["on", "off"],
      fan: ["on", "off"], automation: ["on", "off"], siren: ["on", "off"], remote: ["on", "off"],
      lock: ["locked", "unlocked", "locking", "unlocking", "jammed", "open"],
      cover: ["open", "closed", "opening", "closing"], valve: ["open", "closed", "opening", "closing"],
      person: ["home", "not_home"], device_tracker: ["home", "not_home"],
      sun: ["above_horizon", "below_horizon"],
      alarm_control_panel: ["disarmed", "armed_home", "armed_away", "armed_night", "armed_vacation", "armed_custom_bypass", "pending", "arming", "triggered"],
      media_player: ["off", "on", "idle", "playing", "paused", "standby", "buffering"],
      vacuum: ["docked", "cleaning", "returning", "idle", "paused", "error"],
      input_select: state.attributes?.options || [], select: state.attributes?.options || [],
    }[entityId.split(".")[0]] || [];
    const own = Array.isArray(state.attributes?.options) ? state.attributes.options : [];
    return [...new Set([...common, ...own, state.state, "unavailable", "unknown"])];
  }

  _triggerStateControl() {
    this._stateHost = h("div", { class: "state-host" });
    this._renderTriggerState();
    return this._stateHost;
  }

  /** A list of the entity's states, with "Other…" to type one that is not in it. */
  _renderTriggerState() {
    const f = this._form;
    const options = this._stateOptions(f.trigger_entity_id);
    const typed = h("input", { id: "f-trigger_state", type: "text", value: f.trigger_state, maxlength: 64,
      onInput: (e) => { f.trigger_state = e.target.value; this._schedulePreview(); } });
    if (!options.length || this._stateOther) { this._stateHost.replaceChildren(typed); return; }
    const values = options.includes(f.trigger_state) || !f.trigger_state ? options : [...options, f.trigger_state];
    const select = h("select", { id: "f-trigger_state", onChange: (e) => {
      if (e.target.value === "\u0000other") {
        this._stateOther = true;
        this._renderTriggerState();
        this._stateHost.querySelector("input")?.focus();
        return;
      }
      f.trigger_state = e.target.value;
      this._schedulePreview();
    } },
    ...values.map((v) => h("option", { value: v }, v)),
    h("option", { value: "\u0000other" }, this.t("trigger_state_other")));
    select.value = f.trigger_state || values[0];
    if (!f.trigger_state) f.trigger_state = select.value;
    this._stateHost.replaceChildren(select);
  }

  _triggerEntityChanged() {
    const options = this._stateOptions(this._form.trigger_entity_id);
    this._stateOther = false;
    if (options.length && !options.includes(this._form.trigger_state)) this._form.trigger_state = options[0];
    this._renderTriggerState();
    this._schedulePreview();
  }

  /** One, two or title + value: only where the clock can draw layouts. */
  _notificationLayoutField() {
    const f = this._form;
    // Shown while a layout is set, even on a small screen, so that it can be
    // taken off.
    if (!this._layoutsAvailable() && !f.layout) return null;
    const select = h("select", { id: "f-layout", onChange: (e) => this._setNotificationLayout(e.target.value) },
      ...["", ...NOTIFICATION_LAYOUTS].map((v) => h("option", { value: v }, this.t(`nlayout_${v || "none"}`))));
    select.value = f.layout || "";
    return this._field("layout", this.t("notification_layout"), select, this.t(`nlayout_${f.layout || "none"}_help`) + this._layoutNote(), true);
  }

  /** Why the chosen layout may not be what the clock shows. */
  _layoutNote() {
    if (this._screenTooSmall() && this._form.layout) return ` ${this.t("layout_too_small")}`;
    return this._snapshot?.display?.known === false ? ` ${this.t("layout_waiting")}` : "";
  }

  /** True if the clock said its screen is too low for a layout (a TC001). */
  _screenTooSmall() {
    const display = this._snapshot?.display;
    return Boolean(display && display.known !== false && (display.height || 0) < 16);
  }

  _setNotificationLayout(value) {
    const f = this._form;
    this._syncSegment();
    // Without a layout, as with one line, a notification has one line.
    const count = value === "" || value === "line" ? 1 : 2;
    while (f.segments.length < count) f.segments.push(this._segmentForm({}));
    f.segments.splice(count);
    // A title is 7 pixels high: only the small fonts fit.
    if (value === "title_value" && !TEXT_FONTS.includes(f.segments[0].font)) f.segments[0].font = "";
    f.layout = value;
    f.segment = Math.min(f.segment, count - 1);
    SEGMENT_KEYS.forEach((key) => { f[key] = f.segments[f.segment][key]; });
    this._renderFields();
    this._schedulePreview();
  }

  /** The lines of a notification: each a text and/or an entity, in its own font. */
  _notificationLinesSection() {
    const f = this._form;
    const many = f.segments.length > 1;
    const lineName = (i) => (f.layout === "title_value" ? this.t(i === 0 ? "line_title" : "line_value") : this.t("line_n", { n: i + 1 }));
    const fieldset = h("fieldset", { class: "field wide" }, h("legend", {}, this.t(many ? "lines" : "line")));
    if (many) {
      const tabs = h("div", { class: "tabs segment-tabs", role: "tablist", "aria-label": this.t("lines") });
      f.segments.forEach((_s, i) => tabs.append(h("button", { role: "tab", type: "button", "aria-selected": i === f.segment ? "true" : "false",
        onClick: () => { if (i !== f.segment) this._selectSegment(i); } }, lineName(i))));
      fieldset.append(tabs);
    }
    const fonts = f.layout === "title_value" && f.segment === 0 ? TEXT_FONTS : [...VALUE_FONTS, ...TEXT_FONTS];
    const font = h("select", { id: "f-font", onChange: (e) => { f.font = e.target.value; this._syncSegment(); this._schedulePreview(); } },
      h("option", { value: "" }, this.t("font_default")), ...fonts.map((v) => h("option", { value: v }, this.t(`font_${v}`))));
    font.value = fonts.includes(f.font) ? f.font : "";
    const align = h("select", { id: "f-align", onChange: (e) => { f.align = e.target.value; this._syncSegment(); this._schedulePreview(); } },
      ...["", "start", "end"].map((v) => h("option", { value: v }, this.t(`align_${v || "center"}`))));
    align.value = f.align || "";
    const placed = this._layoutsAvailable() && f.layout;
    const fontField = placed ? this._field("font", this.t("line_font"), font, this.t("line_font_help")) : null;
    const alignField = placed ? this._field("align", this.t("line_align"), align, this.t("line_align_help")) : null;
    fieldset.append(h("div", { class: "fields" },
      this._field("label", this.t("line_text"), this._input("label", "text", { maxlength: 64 }), this.t("line_text_help"), true),
      this._field("entity_id", this.t("line_entity"), this._entityInput(), this.t("line_entity_help"), true),
      fontField,
      alignField,
      this._field("color", this.t("text_color"), this._input("color", "color")),
      this._field("decimals", this.t("decimals"), this._input("decimals", "number", { min: 0, max: 4, step: 1 }), this.t("decimals_help")),
      this._check("hide_when_zero", this.t("hide_when_zero")),
      this._unitFields(),
      this._colorSection(["fixed", "steps", "gradient"], "color_by_value")));
    return fieldset;
  }

  /** How the notification is shown on the clock: a section, at the level of the others. */
  _notificationTimingFields() {
    return [
      this._sectionTitle("notification_timing"),
      this._field("duration", this.t("notification_duration"), this._input("duration", "number", { min: 1, max: 3600, step: 1 }), this.t("notification_duration_help")),
      this._field("repeat", this.t("notification_repeat"), this._input("repeat", "number", { min: 0, max: 100, step: 1 }), this.t("notification_repeat_help")),
      this._check("hold", this.t("notification_hold"), this.t("notification_hold_help")),
      this._check("stack", this.t("notification_stack"), this.t("notification_stack_help")),
      this._field("sound", this.t("notification_sound"), this._input("sound", "text", { maxlength: 64, spellcheck: "false" }), this.t("notification_sound_help")),
    ];
  }

  _renderEditor() {
    clear(this._main);
    const { kind, item } = this._view;
    this._errors = {};
    this._fieldsBox = h("div", { class: "fields" });
    this._modeTabs = h("div", { class: "tabs", role: "tablist", "aria-label": this.t("mode") });
    ["simple", "template"].forEach((mode) => this._modeTabs.append(
      h("button", { role: "tab", "aria-selected": this._form.mode === mode ? "true" : "false", onClick: () => this._setMode(mode) }, this.t(mode))));
    this._saveFeedback = h("div", { class: "feedback", role: "status" });

    const actions = h("div", { class: "row" },
      h("button", { class: "btn primary", onClick: () => this._save() }, this.t("save")),
      h("button", { class: "btn", onClick: () => this._leaveEditor() }, this.t("cancel")),
      item ? h("button", { class: "btn", onClick: () => this._openExport([item.subentry_id]) }, icon("download"), this.t("export")) : null,
      item ? h("button", { class: "btn danger", onClick: () => this._delete() }, this.t("delete")) : null);

    // Preview column
    this._previewCanvas = h("canvas", { role: "img", "aria-label": this.t("preview") });
    this._previewTabs = h("div", { class: "tabs", role: "tablist", "aria-label": this.t("preview") });
    [["sim", "simulated"], ["real", "real_screen"]].forEach(([id, label]) => this._previewTabs.append(
      h("button", { role: "tab", "aria-selected": this._previewTab === id ? "true" : "false", onClick: () => this._setPreviewTab(id) }, this.t(label))));
    this._previewTabs.hidden = !this._snapshot?.features?.screen;
    this._pills = h("div", { class: "pills" });
    this._previewNote = h("div", { class: "muted" });
    this._previewStatus = h("div", { class: "status" });
    this._previewDetail = h("div", { class: "muted" });
    this._json = h("pre", { "aria-label": this.t("json_title") });
    this._generated = h("pre", { "aria-label": this.t("generated_title") });
    this._generatedBox = h("details", { class: "card pad" },
      h("summary", {}, this.t("generated_title")),
      h("div", { class: "row", style: "margin:8px 0" }, h("button", { class: "btn small", onClick: () => this._convert() }, this.t("convert"))),
      this._generated);
    this._testFeedback = h("div", { class: "feedback", role: "status" });

    this._main.append(
      h("div", { class: "row between" }, this._modeTabs, actions),
      this._saveFeedback,
      h("div", { class: "editor" },
        h("section", { class: "card pad form", "aria-label": { app: this.t("edit_app"), notification: this.t("notifications") }[kind] || this.t("indicator") }, this._fieldsBox),
        h("section", { class: "preview" },
          h("div", { class: "card pad", style: "display:flex;flex-direction:column;gap:12px" },
            h("div", { class: "row between" }, h("h2", {}, this.t("preview")), this._previewTabs),
            h("div", { class: "screen", style: "align-self:center" }, this._previewCanvas),
            this._pills, this._previewNote, this._previewStatus, this._previewDetail,
            h("div", { class: "row" }, h("button", { class: "btn", onClick: () => this._test() }, this.t("test")),
              h("span", { class: "muted" }, this.t(kind === "notification" ? "notification_test_note" : "test_note"))),
            this._testFeedback),
          // Useful to look at, rarely needed: closed until asked for.
          h("details", { class: "card pad" }, h("summary", {}, this.t("json_title")), this._json),
          this._generatedBox)));
    this._renderFields();
    this._drawPreview();
  }

  _field(key, label, control, help, wide) {
    const error = h("div", { class: "error-text", role: "alert" });
    this._errors[key] = error;
    return h("div", { class: `field${wide ? " wide" : ""}` },
      h("label", { for: `f-${key}` }, label), control, help ? h("div", { class: "muted" }, help) : null, error);
  }

  _input(key, type = "text", extra = {}) {
    return h("input", { id: `f-${key}`, type, value: this._form[key], ...extra,
      onInput: (e) => {
        this._form[key] = e.target.value;
        if (key === "entity_id") this._entityChanged();
        this._schedulePreview();
      } });
  }

  _entityChanged() {
    const f = this._form;
    this._followAttribute();
    // An icon that follows the app's own entity takes its states from it.
    if (f.icon_mode === "state" && !f.icon_entity_id && this._fieldsBox?.querySelector("#f-icon_mode")) this._refreshIconRules();
    this._shownChanged();
  }

  /** What the app shows changed (its entity or attribute): the unit and the range that suit it. */
  _shownChanged() {
    const f = this._form;
    if (this._unitInput) this._unitInput.placeholder = this._entityUnit() || this.t("custom_unit_placeholder");
    if (f.color_mode !== "gradient" || f.gradient === "custom" || !this._shown()) { this._updateGradientBar(); return; }
    const hadRange = f.gradient_min !== "" || f.gradient_max !== "";
    this._suggestRange();
    if (!hadRange && (f.gradient_min !== "" || f.gradient_max !== "")) {
      const body = this._fieldsBox.querySelector(".color-body");
      if (body) this._renderColorBody(body);
    } else {
      this._updateGradientBar();
    }
  }

  /** "Show the unit", and a unit of one's own shown in place of the entity's. */
  _unitFields() {
    const f = this._form;
    const unit = this._input("unit", "text", { maxlength: 16, spellcheck: "false", disabled: !f.show_unit,
      placeholder: this._entityUnit() || this.t("custom_unit_placeholder") });
    this._unitInput = unit;
    const show = this._check("show_unit", this.t("show_unit"));
    show.querySelector("input").addEventListener("change", (e) => { unit.disabled = !e.target.checked; });
    return [show, this._field("unit", this.t("custom_unit"), unit, this.t("custom_unit_help"))];
  }

  /**
   * What the app shows, as a state: the entity's own, or, for an attribute, its value with the
   * unit Home Assistant gives it (`<attribute>_unit`) and the attribute's name as its kind.
   */
  _shown() {
    const f = this._form;
    const stateObj = this._hass.states[f.entity_id];
    if (!stateObj || !f.attribute) return stateObj;
    const attributes = stateObj.attributes || {};
    const value = attributes[f.attribute];
    return { state: value === undefined || value === null ? "" : String(value),
      attributes: { device_class: f.attribute, unit_of_measurement: attributes[`${f.attribute}_unit`] || "" } };
  }

  /** The unit Home Assistant gives what the app shows, if any. */
  _entityUnit() {
    return this._shown()?.attributes?.unit_of_measurement || "";
  }

  _check(key, label, help) {
    const error = h("div", { class: "error-text", role: "alert" });
    this._errors[key] = error;
    return h("div", { class: "field" },
      h("label", { class: "check" },
        h("input", { type: "checkbox", checked: this._form[key], onChange: (e) => { this._form[key] = e.target.checked; this._schedulePreview(); } }),
        h("span", {}, label, help ? h("span", { class: "muted", style: "display:block" }, help) : null)), error);
  }

  _entityInput(key = "entity_id", placeholder = this.t("entity_placeholder")) {
    return this._entityPicker(key, placeholder, () => {
      if (key === "entity_id") this._entityChanged();
      this._schedulePreview();
    });
  }

  /** The entities Home Assistant knows, with the name it shows for each. */
  _entityIndex() {
    const states = this._hass.states;
    const ids = Object.keys(states);
    if (this._entityIndexCache && this._entityIndexCache.count === ids.length) return this._entityIndexCache.items;
    const items = ids.sort().map((id) => {
      const name = String(states[id]?.attributes?.friendly_name || "");
      return { id, name, haystack: `${id} ${name}`.toLowerCase() };
    });
    this._entityIndexCache = { count: ids.length, items };
    return items;
  }

  /** Entities matching what was typed: every word must appear in the id or the name. */
  _matchEntities(query, limit = 50) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = [];
    for (const item of this._entityIndex()) {
      if (words.every((w) => item.haystack.includes(w))) {
        // What starts with the text comes first.
        const rank = words.length && (item.id.startsWith(words[0]) || item.name.toLowerCase().startsWith(words[0])) ? 0 : 1;
        matches.push({ item, rank });
      }
    }
    matches.sort((a, b) => a.rank - b.rank);
    return matches.slice(0, limit).map((m) => m.item);
  }

  /** What to read of the entity: a weather entity has no number as its state, but a temperature. */
  _followAttribute() {
    const f = this._form;
    const attributes = this._hass.states[f.entity_id]?.attributes;
    if (!attributes) return;
    if (f.attribute && !(f.attribute in attributes)) f.attribute = "";
    if (!f.attribute && f.entity_id.startsWith("weather.") && "temperature" in attributes) {
      f.attribute = "temperature";
    }
    this._renderAttribute();
  }

  /** Read the state of the entity, or one of its attributes. */
  _attributeField() {
    this._attributeHost = h("div", { class: "entity-host" });
    this._renderAttribute();
    return this._field("attribute", this.t("attribute"), this._attributeHost, this.t("attribute_help"));
  }

  _renderAttribute() {
    if (!this._attributeHost) return;
    const f = this._form;
    const attributes = this._hass.states[f.entity_id]?.attributes || {};
    const names = Object.keys(attributes).filter((key) => ["string", "number"].includes(typeof attributes[key]));
    if (f.attribute && !names.includes(f.attribute)) names.push(f.attribute);
    const select = h("select", { id: "f-attribute", onChange: (e) => { f.attribute = e.target.value; this._shownChanged(); this._schedulePreview(); } },
      h("option", { value: "" }, this.t("attribute_state")),
      ...names.sort().map((name) => h("option", { value: name }, name)));
    select.value = f.attribute;
    this._attributeHost.replaceChildren(select);
  }

  /**
   * The entity field. Home Assistant's own picker is used when the page can
   * load it (it is loaded on demand, and may be missing in a custom panel);
   * otherwise our own search field stays, so the field is never empty.
   */
  _entityPicker(key, placeholder, onChange) {
    const host = h("div", { class: "entity-host" }, this._searchPicker(key, placeholder, onChange));
    const swap = () => {
      if (!customElements.get("ha-entity-picker")) return;
      const picker = document.createElement("ha-entity-picker");
      picker.id = `f-${key}`;
      picker.hass = this._hass;
      picker.value = this._form[key] || "";
      picker.allowCustomEntity = true;
      picker.addEventListener("value-changed", (e) => {
        e.stopPropagation();
        const value = e.detail?.value || "";
        if (value === this._form[key]) return;
        this._form[key] = value;
        if (onChange) onChange();
      });
      (this._nativePickers ||= new Set()).add(picker);
      host.replaceChildren(picker);
    };
    if (customElements.get("ha-entity-picker")) swap();
    else this._loadNativePicker().then(() => { if (host.isConnected) swap(); });
    return host;
  }

  /** Ask Home Assistant to load its entity picker, and wait a moment for it. */
  _loadNativePicker() {
    if (!this._nativePickerLoad) {
      const wait = new Promise((resolve) => setTimeout(resolve, 2000));
      const load = (async () => {
        try {
          if (window.loadCardHelpers) await window.loadCardHelpers();
        } catch (_err) { /* the fallback picker stays */ }
        await customElements.whenDefined("ha-entity-picker");
      })();
      this._nativePickerLoad = Promise.race([load, wait]);
    }
    return this._nativePickerLoad;
  }

  /** A text field that suggests entities by name or id, with no limit on how many exist. */
  _searchPicker(key, placeholder, onChange) {
    const input = h("input", { id: `f-${key}`, type: "text", value: this._form[key], placeholder, autocomplete: "off", spellcheck: "false",
      role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false" });
    const list = h("ul", { class: "entity-list", role: "listbox", hidden: true });
    let shown = [];
    let active = -1;
    const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; };
    const pick = (id) => {
      input.value = id;
      this._form[key] = id;
      close();
      if (onChange) onChange();
    };
    const render = () => {
      shown = this._matchEntities(input.value.trim());
      clear(list);
      shown.forEach((item, i) => {
        const row = h("li", { role: "option", class: i === active ? "active" : "", "aria-selected": i === active ? "true" : "false" },
          h("span", { class: "entity-name" }, item.name || item.id), item.name ? h("span", { class: "muted entity-id" }, item.id) : null);
        // Mouse down, not click: the field loses focus before a click lands.
        row.addEventListener("mousedown", (e) => { e.preventDefault(); pick(item.id); });
        list.append(row);
      });
      list.hidden = !shown.length;
      input.setAttribute("aria-expanded", shown.length ? "true" : "false");
    };
    input.addEventListener("input", () => {
      this._form[key] = input.value;
      active = -1;
      render();
      if (onChange) onChange();
    });
    input.addEventListener("focus", render);
    input.addEventListener("blur", close);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { close(); return; }
      if (!shown.length || list.hidden) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
        render();
        list.children[active]?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter" && active >= 0) {
        e.preventDefault();
        pick(shown[active].id);
      }
    });
    return h("div", { class: "entity-picker" }, input, list);
  }

  // ------------------------------------------------------------- icons

  /** The icon of the app, its name typed or picked from the gallery, with a preview. */
  _iconControl() {
    this._iconPreview = h("canvas", { class: "icon-preview", width: 8, height: 8, "aria-hidden": "true" });
    const input = this._input("icon", "text", { maxlength: 64, spellcheck: "false", placeholder: "lametric:2422" });
    input.addEventListener("input", () => this._drawIconPreview());
    this._iconInput = input;
    const control = h("div", { class: "row icon-row" }, this._iconPreview, input,
      h("button", { class: "btn small", type: "button", onClick: () => this._openIconPicker() }, icon("search"), this.t("icon_pick")));
    this._drawIconPreview();
    return control;
  }

  _iconField() {
    const f = this._form;
    // A simple app's icon can follow an entity.
    if (this._view.kind === "app" && f.mode === "simple") return this._iconModeField();
    const control = this._iconControl();
    // A template app's icon is a default for its pages.
    if (f.mode === "template") return this._field("icon", this.t("default_icon"), control, this.t("icon_help_template"), true);
    const help = f.layout ? `${this.t("icon_help_studio")} ${this.t("layout_icon_note")}` : this.t("icon_help_studio");
    return this._field("icon", this.t("icon"), control, help, true);
  }

  _drawIconPreview() {
    const value = this._form.icon || "";
    return this._paintIcon(this._iconPreview, value, () => (this._form.icon || "") === value);
  }

  /** Draw an icon on a small canvas; `current` says whether it is still the one to show. */
  async _paintIcon(canvas, value, current = () => true) {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#0b0b0d";
    ctx.fillRect(0, 0, 8, 8);
    // A bare number is a LaMetric icon too, unless the clock has that file.
    const match = /^(?:lametric:)?(\d{1,7})$/.exec(value);
    canvas.title = match || !value ? "" : this.t("icon_on_clock");
    if (!match) {
      (clockIcon(value, () => this._paintIcon(canvas, value, current)) || []).forEach((color, i) => {
        if (!color) return;
        ctx.fillStyle = color;
        ctx.fillRect(i % 8, Math.floor(i / 8), 1, 1);
      });
      return;
    }
    const pixels = await this._iconPixels(Number(match[1]));
    if (!pixels || !current()) return;
    pixels.forEach((value, i) => {
      if (!Number.isInteger(value) || value <= 0) return;
      ctx.fillStyle = parseColor(value);
      ctx.fillRect(i % 8, Math.floor(i / 8), 1, 1);
    });
  }

  // ------------------------------------------------- icons that follow an entity

  /** What the icon rules say, for the payload: nothing is kept for a fixed icon. */
  _iconRulesPayload() {
    const f = this._form;
    if (f.icon_mode === "state") {
      const icons = {};
      Object.entries(f.icon_states).forEach(([state, name]) => { if (String(name).trim()) icons[state] = String(name).trim(); });
      return { icon_mode: "state", icon_entity_id: f.icon_entity_id, icon_states: icons };
    }
    if (f.icon_mode === "value") {
      const steps = f.icon_steps.filter((step) => String(step.icon).trim())
        .map((step) => ({ min: step.min === "" ? "" : Number(step.min), icon: String(step.icon).trim() }));
      return { icon_mode: "value", icon_entity_id: f.icon_entity_id, icon_steps: steps };
    }
    return { icon_mode: "fixed" };
  }

  /** The entity of the app's first line: what its icon follows unless another is chosen. */
  _ownEntity() {
    const f = this._form;
    return (f.segment === 0 ? f.entity_id : f.segments[0]?.entity_id) || "";
  }

  /** The states an entity can have, for a table of icons to start from. */
  _suggestedStates(entityId) {
    const stateObj = this._hass.states[entityId];
    const domain = entityId.split(".")[0];
    if (domain === "weather") return WEATHER_CONDITIONS;
    const options = stateObj?.attributes?.options;
    if (Array.isArray(options) && options.length) return options.map(String);
    if (["binary_sensor", "switch", "light", "input_boolean", "fan", "siren", "automation", "remote"].includes(domain)) return ["on", "off"];
    if (["person", "device_tracker"].includes(domain)) return ["home", "not_home"];
    return [];
  }

  /** A state as Home Assistant says it ("Open", "Rainy"), as far as it can. */
  _stateLabel(entityId, state) {
    const stateObj = this._hass.states[entityId];
    if (stateObj && typeof this._hass.formatEntityState === "function") {
      try {
        const label = this._hass.formatEntityState(stateObj, state);
        if (label) return String(label);
      } catch (_err) { /* the state is shown as it is */ }
    }
    return state;
  }

  /** The icon field of a simple app: one icon, or one that follows the state or the value of an entity. */
  _iconModeField() {
    const f = this._form;
    const select = h("select", { id: "f-icon_mode",
      onChange: (e) => { f.icon_mode = e.target.value; renderBody(); this._schedulePreview(); } },
      ...ICON_MODES.map((mode) => h("option", { value: mode }, this.t(`icon_mode_${mode}`))));
    select.value = f.icon_mode;
    const body = h("div", { class: "icon-rules" });
    const renderBody = () => {
      body.replaceChildren(...this._iconModeBody());
      help.textContent = this.t(`icon_mode_${f.icon_mode}_help`);
    };
    const help = h("div", { class: "muted" });
    const field = this._field("icon_mode", this.t("icon"), h("div", {}, select, help, body), null, true);
    // Every problem with the icon shows under the field.
    ["icon", "icon_entity_id", "icon_states", "icon_steps"].forEach((key) => { this._errors[key] = this._errors.icon_mode; });
    renderBody();
    return field;
  }

  _iconModeBody() {
    const f = this._form;
    if (f.icon_mode === "fixed") {
      const control = this._iconControl();
      const note = f.layout ? `${this.t("icon_help_studio")} ${this.t("layout_icon_note")}` : this.t("icon_help_studio");
      return [control, h("div", { class: "muted" }, note)];
    }
    const rules = h("div", { class: "rows" });
    const entityLabel = f.icon_mode === "state" ? this.t("icon_follow_entity") : this.t("icon_value_entity");
    const entityHelp = f.icon_mode === "state" ? this.t("icon_follow_entity_help") : this.t("icon_value_entity_help");
    const entity = h("div", { class: "field" },
      h("div", { class: "sub" }, entityLabel),
      this._entityPicker("icon_entity_id", this.t("icon_entity_placeholder"), () => { renderRules(); this._schedulePreview(); }),
      h("div", { class: "muted" }, entityHelp));
    const renderRules = () => { rules.replaceChildren(...(f.icon_mode === "state" ? this._stateRules() : this._stepRules(renderRules))); };
    renderRules();
    const fallback = f.icon_mode === "state" ? this.t("icon_default_state") : this.t("icon_default_value");
    return [entity, rules, h("div", { class: "sub" }, fallback), this._iconControl()];
  }

  /** One row of rules: a preview, the icon's name, the gallery, and a button to empty it. */
  _iconRuleRow(lead, get, set, extra = null) {
    const canvas = h("canvas", { class: "icon-preview", width: 8, height: 8, "aria-hidden": "true" });
    let token = 0;
    const paint = () => {
      const mine = ++token;
      this._paintIcon(canvas, get() || "", () => mine === token);
    };
    const input = h("input", { type: "text", maxlength: 64, spellcheck: "false", placeholder: "lametric:2422", value: get() || "",
      onInput: (e) => { set(e.target.value); paint(); this._schedulePreview(); } });
    const pick = (value) => { set(value); input.value = value; paint(); this._schedulePreview(); };
    paint();
    return h("div", { class: "row icon-rule" }, lead, canvas, input,
      h("button", { class: "btn small", type: "button", onClick: () => this._openIconPicker(pick) }, icon("search"), this.t("icon_pick")),
      extra || h("button", { class: "icon-btn", type: "button", "aria-label": this.t("icon_rule_clear"), title: this.t("icon_rule_clear"),
        onClick: () => pick("") }, icon("close")));
  }

  /** An icon for each state: those the entity can have, and any other typed in. */
  _stateRules() {
    const f = this._form;
    const entityId = f.icon_entity_id || this._ownEntity();
    const states = [...new Set([...this._suggestedStates(entityId), ...Object.keys(f.icon_states)])];
    const rows = states.map((state) => this._iconRuleRow(
      h("span", { class: "rule-state", title: state }, this._stateLabel(entityId, state)),
      () => f.icon_states[state], (value) => { f.icon_states[state] = value; }));
    const custom = h("input", { type: "text", maxlength: 64, spellcheck: "false", placeholder: this.t("icon_state_placeholder"),
      "aria-label": this.t("icon_state_add") });
    const add = () => {
      const state = custom.value.trim();
      if (!state) return;
      if (!(state in f.icon_states)) f.icon_states[state] = "";
      this._refreshIconRules();
    };
    custom.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
    return [...rows, h("div", { class: "row" }, custom,
      h("button", { class: "btn small", type: "button", onClick: add }, icon("plus"), this.t("icon_state_add")))];
  }

  /** Steps: from a value and above, an icon. */
  _stepRules(rerender) {
    const f = this._form;
    const rows = f.icon_steps.map((step, index) => {
      const min = h("input", { type: "number", class: "rule-min", style: "width: 6em; flex: none", step: "any", value: step.min, "aria-label": this.t("icon_step_from"),
        onInput: (e) => { step.min = e.target.value; this._schedulePreview(); } });
      const lead = h("span", { class: "row", style: "flex: none; flex-wrap: nowrap; align-items: center; gap: 6px" }, h("span", { class: "muted" }, this.t("icon_step_from")), min);
      const remove = h("button", { class: "icon-btn", type: "button", "aria-label": this.t("icon_step_remove"), title: this.t("icon_step_remove"),
        onClick: () => { f.icon_steps.splice(index, 1); rerender(); this._schedulePreview(); } }, icon("close"));
      return this._iconRuleRow(lead, () => step.icon, (value) => { step.icon = value; }, remove);
    });
    const add = h("button", { class: "btn small", type: "button", disabled: f.icon_steps.length >= MAX_ICON_STEPS,
      onClick: () => { f.icon_steps.push({ min: f.icon_steps.length ? "" : "0", icon: "" }); rerender(); } }, icon("plus"), this.t("icon_step_add"));
    return [...rows, h("div", { class: "row" }, add)];
  }

  /** Draw the rules again, after the table or the steps changed. */
  _refreshIconRules() {
    const select = this._fieldsBox?.querySelector("#f-icon_mode");
    if (select) select.dispatchEvent(new Event("change"));
  }

  // Icons stored on the clock are read through Home Assistant, per clock.
  _setClockIcons(snapshot) {
    const entryId = snapshot.entry_id;
    if (!snapshot.features?.icon_files || !snapshot.loaded) return setClockIcons(null, null);
    setClockIcons(entryId, (name) => this._hass.callWS({ type: "awtrix_studio/icons/clock", entry_id: entryId, name }));
  }

  async _iconPixels(id) {
    this._iconCache = this._iconCache || new Map();
    if (!this._iconCache.has(id)) {
      this._iconCache.set(id, this._hass.callWS({ type: "awtrix_studio/icons/get", icon_id: id })
        .then((r) => (Array.isArray(r.pixels) && r.pixels.length === 64 ? r.pixels : null))
        .catch(() => null));
    }
    return this._iconCache.get(id);
  }

  /** `onPick(value)` takes the icon instead of the app's own icon field. */
  _openIconPicker(onPick = null) {
    this._closeIconPicker();
    this._onIconPick = onPick;
    const search = h("input", { type: "search", class: "picker-search", placeholder: this.t("icon_search_placeholder"),
      "aria-label": this.t("icon_search_placeholder"), maxlength: 64 });
    const grid = h("div", { class: "picker-grid", role: "listbox", "aria-label": this.t("icon_pick") });
    const status = h("div", { class: "muted", role: "status" });
    const more = h("button", { class: "btn small", type: "button", hidden: true }, this.t("icon_more"));
    const state = { query: "", page: 1, token: 0 };

    const run = async (append) => {
      const token = ++state.token;
      status.textContent = this.t("icon_searching");
      more.hidden = true;
      let result;
      try {
        result = await this._hass.callWS({ type: "awtrix_studio/icons/search", query: state.query, page: state.page });
      } catch (err) {
        if (token === state.token) status.textContent = this.t("icon_unavailable");
        return;
      }
      if (token !== state.token) return;
      if (!append) clear(grid);
      (result.icons || []).forEach((item) => {
        const id = Number(item.id);
        if (!Number.isInteger(id) || id <= 0) return;
        const img = h("img", { src: `${LAMETRIC_THUMB}${id}`, alt: "", width: 32, height: 32, loading: "lazy" });
        grid.append(h("button", { class: "picker-item", type: "button", role: "option", title: String(item.name || id),
          onClick: () => this._pickIcon(id) },
          img, h("span", { class: "picker-name" }, String(item.name || id)),
          h("span", { class: "muted picker-id" }, `${id}${item.animated ? " · " + this.t("icon_animated") : ""}`)));
      });
      status.textContent = grid.children.length ? "" : this.t("icon_none");
      more.hidden = !result.more;
    };
    search.addEventListener("input", () => {
      clearTimeout(this._iconSearchTimer);
      this._iconSearchTimer = setTimeout(() => { state.query = search.value.trim(); state.page = 1; run(false); }, ICON_SEARCH_DEBOUNCE);
    });
    more.addEventListener("click", () => { state.page += 1; run(true); });

    const dialog = h("div", { class: "picker", role: "dialog", "aria-modal": "true", "aria-label": this.t("icon_pick") },
      h("div", { class: "row between" }, h("h2", {}, this.t("icon_pick")),
        h("button", { class: "icon-btn", type: "button", "aria-label": this.t("cancel"), onClick: () => this._closeIconPicker() }, icon("close"))),
      h("div", { class: "muted" }, this.t("icon_picker_help")),
      search, status, grid, more);
    this._picker = h("div", { class: "picker-backdrop", onClick: (e) => { if (e.target === this._picker) this._closeIconPicker(); } }, dialog);
    this._picker.addEventListener("keydown", (e) => { if (e.key === "Escape") this._closeIconPicker(); });
    this.shadowRoot.append(this._picker);
    search.focus();
    run(false);
  }

  _closeIconPicker() {
    clearTimeout(this._iconSearchTimer);
    if (this._picker) this._picker.remove();
    this._picker = null;
  }

  _pickIcon(id) {
    if (this._onIconPick) {
      const onPick = this._onIconPick;
      this._closeIconPicker();
      onPick(`lametric:${id}`);
      return;
    }
    this._form.icon = `lametric:${id}`;
    if (this._iconInput) this._iconInput.value = this._form.icon;
    this._closeIconPicker();
    this._drawIconPreview();
    this._schedulePreview();
  }

  // ---------------------------------------------------------- progress

  _progressSection(always = false) {
    const f = this._form;
    const body = h("div", { class: "color-body" });
    const render = () => {
      clear(body);
      if (!f.progress) return;
      const sameColor = h("label", { class: "check" },
        h("input", { type: "checkbox", checked: f.progress_same_color,
          onChange: (e) => { f.progress_same_color = e.target.checked; render(); this._schedulePreview(); } }),
        h("span", {}, this.t("progress_same_color")));
      body.append(
        this._field("progress_entity", this.t("progress_entity"), this._entityInput("progress_entity", this.t("progress_entity_placeholder")), this.t("progress_entity_help"), true),
        h("div", { class: "fields" },
          this._field("progress_min", this.t("progress_min"), this._input("progress_min", "number", { step: "any" })),
          this._field("progress_max", this.t("progress_max"), this._input("progress_max", "number", { step: "any" }))),
        sameColor,
        h("div", { class: "row" },
          f.progress_same_color ? "" : this._field("progress_color", this.t("progress_color"), this._input("progress_color", "color")),
          this._field("progress_bg", this.t("progress_bg"), this._input("progress_bg", "color"))));
    };
    const toggle = h("label", { class: "check" },
      h("input", { type: "checkbox", checked: f.progress,
        onChange: (e) => { f.progress = e.target.checked; render(); this._schedulePreview(); } }),
      h("span", {}, this.t("progress_show"), h("span", { class: "muted", style: "display:block" }, this.t("progress_help"))));
    render();
    return h("fieldset", { class: "field wide" }, h("legend", {}, this.t("progress")), always ? null : toggle, body);
  }

  _renderFields() {
    clear(this._fieldsBox);
    this._errors = {};
    const { kind, item } = this._view;
    const f = this._form;
    const box = this._fieldsBox;
    Array.from(this._modeTabs.children).forEach((tab, i) => tab.setAttribute("aria-selected", ["simple", "template"][i] === f.mode ? "true" : "false"));

    if (kind === "notification") box.append(...this._notificationTriggerFields());
    if (kind === "app" && !item) box.append(this._field("app_name", this.t("app_name"), this._input("app_name", "text", { maxlength: 32, spellcheck: "false" }), this.t("app_name_help"), true));
    if (kind === "indicator" && !item) {
      const used = this._items("indicator").map((i) => i.data.indicator);
      const select = h("select", { id: "f-indicator", onChange: (e) => { f.indicator = e.target.value; this._schedulePreview(); } },
        ...["1", "2", "3"].filter((n) => !used.includes(n) || n === f.indicator).map((n) => h("option", { value: n }, this.t(`indicator_${n}`))));
      select.value = f.indicator;
      box.append(this._field("indicator", this.t("indicator"), select, null, true));
    }

    if (f.mode === "template") {
      const textarea = h("textarea", { id: "f-template", spellcheck: "false", rows: 16,
        onInput: (e) => { f.template = e.target.value; this._schedulePreview(); } });
      textarea.value = f.template;
      box.append(this._field("template", this.t("template_label"), textarea, { app: this.t("template_help"), notification: this.t("notification_template_help") }[kind] || this.t("template_help_indicator"), true));
      if (kind === "notification") box.append(this._iconField());
      if (kind === "app") {
        box.append(
          this._iconField(),
          this._field("page_interval", this.t("page_interval"), this._input("page_interval", "number", { min: 0.5, max: 60, step: 0.1 })),
          this._field("lifetime", this.t("lifetime"), this._input("lifetime", "number", { min: 0, max: 86400, step: 1 })),
          this._check("cycle_only_on_screen", this.t("cycle_only_on_screen"), this.t("cycle_help")),
          this._check("hide_when_empty", this.t("hide_when_empty"), this.t("hide_help")),
          this._displaySection());
      }
      return;
    }

    if (kind === "notification") {
      append(box, this._sectionTitle("notification_content"), this._notificationLayoutField(), this._notificationLinesSection(), this._iconField(),
        ...this._notificationTimingFields());
      return;
    }
    if (kind !== "indicator") {
      append(box, this._layoutField(), this._fontFields(), this._segmentsSection(), this._iconField());
      if (f.segments.length > 1 && !f.layout) {
        box.append(this._field("separator", this.t("separator"), this._input("separator", "text", { maxlength: 8, spellcheck: "false" }),
          this.t("separator_help")));
      }
      // A layout shows a bar only when it is made for one.
      if (!f.layout) box.append(this._progressSection());
      else if (f.layout === "value_bar") box.append(this._progressSection(true));
      box.append(this._displaySection());
    } else {
      box.append(this._field("entity_id", this.t("entity"), this._entityInput(), null, true));
      const effect = h("select", { id: "f-effect", onChange: (e) => { f.effect = e.target.value; this._schedulePreview(); } },
        ...["none", "blink", "fade"].map((v) => h("option", { value: v }, this.t(`effect_${v}`))));
      effect.value = f.effect;
      box.append(
        this._colorSection(["state", "gradient"], "indicator_lights"),
        this._field("effect", this.t("effect"), effect),
        this._field("effect_interval", this.t("effect_interval"), this._input("effect_interval", "number", { min: 100, max: 10000, step: 100 })));
    }
  }

  // ------------------------------------------------------------ layouts

  /** Layouts need AWTRIX NG on a large display (a TC002, 52 × 16). */
  _layoutsAvailable() {
    if (!this._isNG()) return false;
    const display = this._snapshot?.display;
    // Until the clock has told its size, offer the layouts rather than hide
    // them: the size arrives a moment after a reload, and a form opened
    // before then would never get them.
    if (!display || display.known === false) return true;
    return (display.height || 0) >= 16;
  }

  /** How a simple app is drawn: one line at double size, or a layout. */
  _layoutField() {
    const f = this._form;
    if (!this._layoutsAvailable() && !f.layout) return null;
    const select = h("select", { id: "f-layout", onChange: (e) => this._setLayout(e.target.value, select) },
      ...["", ...LAYOUTS].map((v) => h("option", { value: v }, this.t(`layout_${v || "line"}`))));
    select.value = f.layout;
    return this._field("layout", this.t("layout"), select, this.t(`layout_${f.layout || "line"}_help`) + this._layoutNote(), true);
  }

  /** The fonts of a layout: the value's, and the title's or the lines'. */
  _fontFields() {
    const f = this._form;
    if (!f.layout) return null;
    const select = (key, fonts) => {
      const control = h("select", { id: `f-${key}`, onChange: (e) => { f[key] = e.target.value; this._schedulePreview(); } },
        ...fonts.map((font) => h("option", { value: font }, this.t(`font_${font}`))));
      control.value = f[key];
      return control;
    };
    const text = { title_value: "title_font", two_lines: "lines_font", value_time: "time_font" }[f.layout];
    return h("div", { class: "fields wide" },
      this._field("value_font", this.t("value_font"), select("value_font", VALUE_FONTS),
        this.t(f.layout === "two_lines" ? "value_font_alone_help" : "value_font_help")),
      text ? this._field("text_font", this.t(text), select("text_font", TEXT_FONTS)) : null);
  }

  async _setLayout(value, select) {
    const f = this._form;
    this._syncSegment();
    // Two lines show two entities, the other layouts one.
    const keep = value === "two_lines" ? 2 : value ? 1 : MAX_SEGMENTS;
    if (f.segments.length > keep) {
      if (!(await this._confirm(this.t("layout_drop_entities", { n: keep })))) {
        select.value = f.layout;
        return;
      }
      f.segments.splice(keep);
    }
    // A second entity is added and opened, ready to be filled in.
    if (value === "two_lines" && f.segments.length < 2) f.segment = f.segments.push(this._segmentForm({})) - 1;
    f.segment = Math.min(f.segment, f.segments.length - 1);
    SEGMENT_KEYS.forEach((key) => { f[key] = f.segments[f.segment][key]; });
    f.layout = value;
    if (value === "value_bar") f.progress = true;
    this._renderFields();
    this._schedulePreview();
  }

  // ------------------------------------------------- entities of a line

  /** The entities of a simple app: tabs to pick one, and its fields. */
  _segmentsSection() {
    const f = this._form;
    const many = f.segments.length > 1;
    const name = (s, i) => s.label || s.entity_id.split(".").pop() || this.t("segment_n", { n: i + 1 });
    const legend = f.layout === "two_lines" ? "entities_lines" : many ? "entities_line" : "entity";
    const fieldset = h("fieldset", { class: "field wide" }, h("legend", {}, this.t(legend)));
    if (many) {
      const tabs = h("div", { class: "tabs segment-tabs", role: "tablist", "aria-label": this.t("entities_line") });
      f.segments.forEach((s, i) => tabs.append(h("button", { role: "tab", type: "button", "aria-selected": i === f.segment ? "true" : "false",
        onClick: () => { if (i !== f.segment) this._selectSegment(i); } }, `${i + 1}. ${name(s, i)}`)));
      // Tab names follow what is typed, without rebuilding the form.
      fieldset.addEventListener("input", () => {
        this._syncSegment();
        tabs.children[f.segment].textContent = `${f.segment + 1}. ${name(f.segments[f.segment], f.segment)}`;
      });
      fieldset.append(tabs);
      if (this._isNG() && !f.layout) fieldset.append(h("div", { class: "muted" }, this.t("segments_ng_note")));
    }
    fieldset.append(h("div", { class: "fields" },
      this._field("entity_id", this.t("entity"), this._entityInput(), null, true),
      this._attributeField(),
      f.layout === "title_value"
        ? this._field("label", this.t("title_label"), this._input("label", "text", { maxlength: 64 }), this.t("title_label_help"))
        : this._field("label", this.t("label"), this._input("label", "text", { maxlength: 64 }), this.t("label_help")),
      this._labelColorField(),
      this._field("color", this.t("text_color"), this._input("color", "color")),
      this._field("decimals", this.t("decimals"), this._input("decimals", "number", { min: 0, max: 4, step: 1 }), this.t("decimals_help")),
      this._check("hide_when_zero", this.t("hide_when_zero"), many ? this.t("hide_when_zero_segment") : null),
      this._unitFields(),
      this._colorSection(["fixed", "steps", "gradient"], "color_by_value")));
    // A layout has a fixed number of entities: its own choice sets it.
    if (!f.layout) {
      fieldset.append(h("div", { class: "row" },
        f.segments.length < MAX_SEGMENTS
          ? h("button", { class: "btn small", type: "button", onClick: () => this._addSegment() }, icon("plus"), this.t("add_segment")) : null,
        many ? h("button", { class: "btn small", type: "button", onClick: () => this._removeSegment() }, this.t("remove_segment")) : null));
    }
    return fieldset;
  }

  /** The label's own color; empty, the label takes the value's (a title is grey). */
  _labelColorField() {
    const f = this._form;
    const title = f.layout === "title_value";
    const fallback = () => (title ? "#969696" : f.color);
    const state = h("span", { class: "muted" });
    const input = h("input", { id: "f-label_color", type: "color", value: f.label_color || fallback(),
      onInput: (e) => { f.label_color = e.target.value; show(); this._schedulePreview(); } });
    const reset = h("button", { class: "btn small", type: "button",
      onClick: () => { f.label_color = ""; input.value = fallback(); show(); this._syncSegment(); this._schedulePreview(); } },
    this.t("label_color_clear"));
    const show = () => {
      state.textContent = f.label_color ? "" : this.t(title ? "label_color_grey" : "label_color_same");
      reset.hidden = !f.label_color;
    };
    show();
    return this._field("label_color", this.t("label_color"), h("div", { class: "row" }, input, reset, state),
      this.t(title ? "label_color_title_help" : "label_color_help"));
  }

  // ---------------------------------------------------- display options

  _displaySection() {
    const fieldset = h("fieldset", { class: "field wide" });
    // Groups stay open or closed when the section is rebuilt.
    this._displayOpen = this._displayOpen || { timing: true };
    const render = () => {
      clear(fieldset);
      Object.keys(this._errors).filter((key) => key.startsWith("display.")).forEach((key) => delete this._errors[key]);
      append(fieldset, h("legend", {}, this.t("display")), h("div", { class: "muted" }, this.t("display_help")),
        this._displayGroup("timing", this._displayTiming()),
        this._displayGroup("text", this._displayText(render)),
        this._displayGroup("background", this._displayBackground(render)),
        // AWTRIX NG has no `save`: only template apps keep something here.
        this._isNG() && this._form.mode !== "template" ? null : this._displayGroup("advanced", this._displayAdvanced()));
    };
    render();
    return fieldset;
  }

  _displayGroup(name, body) {
    const details = h("details", { class: "display-group", open: Boolean(this._displayOpen[name]) },
      h("summary", {}, this.t(`display_${name}`)), body);
    details.addEventListener("toggle", () => { this._displayOpen[name] = details.open; });
    return details;
  }

  /** A display option control; errors come back as `display.<awtrix key>`. */
  _dField(key, label, control, help, wide) {
    const error = h("div", { class: "error-text", role: "alert" });
    this._errors[`display.${key}`] = error;
    return h("div", { class: `field${wide ? " wide" : ""}` },
      h("label", { for: `d-${key}` }, label), control, help ? h("div", { class: "muted" }, help) : null, error);
  }

  _dInput(key, type = "text", extra = {}, onChange) {
    const d = this._form.display;
    return h("input", { id: `d-${key}`, type, value: d[key], ...extra,
      onInput: (e) => { d[key] = e.target.value; if (onChange) onChange(); this._schedulePreview(); } });
  }

  _dSelect(key, options, onChange) {
    const d = this._form.display;
    const select = h("select", { id: `d-${key}`, onChange: (e) => { d[key] = e.target.value; if (onChange) onChange(); this._schedulePreview(); } },
      ...options.map(([value, label]) => h("option", { value }, label)));
    select.value = d[key];
    return select;
  }

  _dCheck(key, label, help, onChange) {
    const d = this._form.display;
    const error = h("div", { class: "error-text", role: "alert" });
    this._errors[`display.${key}`] = error;
    return h("div", { class: "field" },
      h("label", { class: "check" },
        h("input", { type: "checkbox", checked: d[key], onChange: (e) => { d[key] = e.target.checked; if (onChange) onChange(); this._schedulePreview(); } }),
        h("span", {}, label, help ? h("span", { class: "muted", style: "display:block" }, help) : null)), error);
  }

  _displayTiming() {
    return h("div", { class: "fields" },
      this._dField("duration", this.t("duration"), this._dInput("duration", "number", { min: 1, max: 3600, step: 1, placeholder: this.t("clock_default") }),
        this.t("duration_help")),
      this._dField("repeat", this.t("repeat"), this._dInput("repeat", "number", { min: -1, max: 100, step: 1, placeholder: this.t("no_limit") }),
        this.t("repeat_help")),
      this._dField("scrollSpeed", this.t("scroll_speed"), this._dInput("scrollSpeed", "number", { min: 10, max: 500, step: 10, placeholder: "100" }),
        this.t("scroll_speed_help")),
      this._dField("pushIcon", this.t("push_icon"), this._dSelect("pushIcon", [0, 1, 2].map((n) => [String(n), this.t(`push_icon_${n}`)]))),
      this._isNG() ? this._scrollModeField() : this._dCheck("noScroll", this.t("no_scroll")));
  }

  /** AWTRIX NG: how a long text moves; "never" is `noScroll`, the others `scrollMode`. */
  _scrollModeField() {
    const field = this._dField("scrollMode", this.t("scroll_mode"),
      this._dSelect("scrollMode", SCROLL_MODES.map((mode) => [mode, this.t(`scroll_mode_${mode}`)])));
    this._errors["display.noScroll"] = this._errors["display.scrollMode"];
    return field;
  }

  /** AWTRIX NG: how the app's palette moves and how far it stretches. */
  _paletteFields() {
    if (!this._paletteMoves()) return [];
    return [
      this._dField("paletteSpeed", this.t("palette_speed"),
        this._dInput("paletteSpeed", "number", { min: 0, max: 10, step: 0.1, placeholder: "0" }), this.t("palette_speed_help")),
      this._dField("paletteSpan", this.t("palette_span"),
        this._dInput("paletteSpan", "number", { min: 0, max: 512, step: 1, placeholder: "0" }), this.t("palette_span_help")),
    ];
  }

  _displayText(rerender) {
    const d = this._form.display;
    const styles = ["none", "rainbow", "gradient", "blink", "fade"].map((v) => [v, this.t(`text_style_${v}`)]);
    const style = this._dField("style", this.t("text_style"), this._dSelect("style", styles, rerender),
      this.t(this._isNG() ? "text_style_help_ng" : "text_style_help"));
    // The server reports a style conflict on the key it refused.
    ["rainbow", "gradient", "blinkText", "fadeText"].forEach((key) => { this._errors[`display.${key}`] = this._errors["display.style"]; });
    let styleOptions = null;
    if (d.style === "gradient") {
      styleOptions = h("div", { class: "row" },
        this._dField("gradient_from", this.t("gradient_from"), this._dInput("gradient_from", "color")),
        this._dField("gradient_to", this.t("gradient_to"), this._dInput("gradient_to", "color")));
    } else if (d.style === "blink" || d.style === "fade") {
      styleOptions = this._dField("style_interval", this.t("style_interval"), this._dInput("style_interval", "number", { min: 50, max: 60000, step: 50 }));
    }
    return h("div", { class: "fields" },
      this._dField("textCase", this.t("text_case"), this._dSelect("textCase", [0, 1, 2].map((n) => [String(n), this.t(`text_case_${n}`)]))),
      this._dField("textOffset", this.t("text_offset"), this._dInput("textOffset", "number", { min: -32, max: 32, step: 1, placeholder: "0" }),
        this.t("text_offset_help")),
      this._dCheck("center", this.t("center")),
      this._isNG() ? null : this._dCheck("topText", this.t("top_text")),
      style, styleOptions || h("div"), ...this._paletteFields());
  }

  _displayBackground(rerender) {
    const d = this._form.display;
    // Names the clock announces (AWTRIX NG), else the documented ones.
    const offered = this._snapshot?.capabilities || {};
    const palettes = h("datalist", { id: "awtrix-studio-palettes" }, ...(offered.palettes?.length ? offered.palettes : PALETTES).map((name) => h("option", { value: name })));
    const effects = offered.effects?.length ? offered.effects : EFFECTS;
    const overlays = this._isNG() ? (offered.overlays?.length ? offered.overlays : OVERLAYS.filter((name) => name !== "clear")) : OVERLAYS;
    const speed = this._isNG()
      ? this._dInput("effect_speed", "number", { min: 0.1, max: 10, step: 0.1, placeholder: "1" })
      : this._dInput("effect_speed", "number", { min: 1, max: 20, step: 1, placeholder: this.t("effect_default") });
    const effectFields = d.effect ? [
      this._dField("speed", this.t(this._isNG() ? "effect_speed_ng" : "effect_speed"), speed,
        this.t(this._isNG() ? "effect_speed_help_ng" : "effect_speed_help")),
      this._dField("palette", this.t("effect_palette"),
        h("div", {}, this._dInput("effect_palette", "text", { list: "awtrix-studio-palettes", maxlength: 32, spellcheck: "false",
          placeholder: this.t("effect_default") }), palettes), this.t("effect_palette_help")),
      this._dField("blend", this.t("effect_blend"), this._dSelect("effect_blend",
        [["", this.t("effect_default")], ["true", this.t("yes")], ["false", this.t("no")]])),
    ] : [];
    return h("div", { class: "fields" },
      this._dCheck("background_on", this.t("background_on"), null, rerender),
      d.background_on ? this._dField("background", this.t("background_color"), this._dInput("background", "color")) : h("div"),
      this._dField("effect", this.t("effect_bg"), this._dSelect("effect", [["", this.t("none")], ...effects.map((name) => [name, name])], rerender),
        this.t("effect_bg_help")),
      this._dField("overlay", this.t("overlay"), this._dSelect("overlay", [["", this.t("none")], ...overlays.map((name) => [name, this.t(`overlay_${name}`) === `overlay_${name}` ? name : this.t(`overlay_${name}`)])]),
        this.t("overlay_help")),
      ...effectFields);
  }

  _displayAdvanced() {
    const template = this._form.mode === "template";
    return h("div", { class: "fields" },
      template ? this._dField("lifetimeMode", this.t("lifetime_mode"),
        this._dSelect("lifetimeMode", [0, 1].map((n) => [String(n), this.t(`lifetime_mode_${n}`)])), this.t("lifetime_mode_help")) : null,
      this._isNG() ? null : this._dCheck("save", this.t("save_on_clock"), this.t("save_on_clock_help")));
  }

  // ------------------------------------------------- color by value

  _colorSection(modes, legend) {
    const tabs = h("div", { class: "tabs", role: "tablist", "aria-label": this.t(legend) });
    const body = h("div", { class: "color-body" });
    const select = (mode) => {
      this._form.color_mode = mode;
      Array.from(tabs.children).forEach((tab, i) => tab.setAttribute("aria-selected", modes[i] === mode ? "true" : "false"));
      if (mode === "gradient") this._suggestRange();
      this._renderColorBody(body);
      this._schedulePreview();
    };
    modes.forEach((mode) => tabs.append(h("button", { role: "tab", "aria-selected": this._form.color_mode === mode ? "true" : "false",
      onClick: () => select(mode) }, this.t(`color_mode_${mode}`))));
    this._renderColorBody(body);
    return h("fieldset", { class: "field wide" }, h("legend", {}, this.t(legend)), tabs, body);
  }

  _renderColorBody(body) {
    clear(body);
    const f = this._form;
    const error = (key) => {
      const el = h("div", { class: "error-text", role: "alert" });
      this._errors[key] = el;
      return el;
    };
    if (f.color_mode === "fixed") {
      body.append(h("div", { class: "muted" }, this.t("color_fixed_help")));
    } else if (f.color_mode === "state") {
      body.append(h("div", { class: "fields" },
        this._field("active_state", this.t("active_state"), this._input("active_state", "text", { maxlength: 64 })),
        this._field("color", this.t("color"), this._input("color", "color"))));
    } else if (f.color_mode === "steps") {
      const row = (n, label) => {
        const err = error(`color_${n}`);
        this._errors[`threshold_${n}`] = err;
        return h("div", { class: "row" },
          h("label", { for: `f-threshold_${n}` }, label),
          h("div", { class: "field", style: "width:110px" }, this._input(`threshold_${n}`, "number", { step: "any" })),
          h("span", { "aria-hidden": "true" }, "→"),
          h("div", { class: "field" }, this._input(`color_${n}`, "color", { "aria-label": `${label} · ${this.t("color")}` })),
          err);
      };
      body.append(h("div", { class: "muted" }, this.t("color_steps_help")), row(1, this.t("above")), row(2, this.t("then_above")));
    } else {
      body.append(this._gradientEditor(error));
    }
  }

  _gradientEditor(error) {
    const f = this._form;
    const wrap = h("div", { class: "gradient-editor" });
    const presets = h("div", { class: "presets", role: "radiogroup", "aria-label": this.t("gradient") });
    [...Object.keys(PRESETS), "custom"].forEach((name) => {
      const swatch = h("span", { class: "preset-swatch" + (name === "custom" ? " custom" : "") });
      if (name !== "custom") swatch.style.background = presetCss(name);
      presets.append(h("button", { class: "preset", role: "radio", "aria-checked": f.gradient === name ? "true" : "false",
        onClick: () => this._pickGradient(name, wrap) }, swatch, h("span", {}, this.t(`gradient_${name}`))));
    });
    wrap.append(presets, error("gradient"));

    if (f.gradient === "custom") {
      const list = h("div", { class: "stops" });
      f.gradient_stops.forEach((stop, i) => {
        list.append(h("div", { class: "row stop" },
          h("input", { type: "number", step: "any", value: stop.value, "aria-label": this.t("stop_value", { n: i + 1 }), class: "stop-value",
            onInput: (e) => { stop.value = e.target.value; this._updateGradientBar(); this._schedulePreview(); } }),
          h("input", { type: "color", value: stop.color, "aria-label": this.t("stop_color", { n: i + 1 }),
            onInput: (e) => { stop.color = e.target.value; this._updateGradientBar(); this._schedulePreview(); } }),
          f.gradient_stops.length > 2 ? h("button", { class: "btn small", "aria-label": this.t("remove_stop", { n: i + 1 }),
            onClick: () => { f.gradient_stops.splice(i, 1); this._rerenderGradient(wrap); this._schedulePreview(); } }, "✕") : null));
      });
      wrap.append(h("div", { class: "muted" }, this.t("custom_help")), list,
        f.gradient_stops.length < MAX_STOPS ? h("button", { class: "btn small", style: "align-self:flex-start", onClick: () => this._addStop(wrap) },
          icon("plus"), this.t("add_stop")) : "",
        error("gradient_stops"));
    } else {
      wrap.append(h("div", { class: "fields" },
        this._field("gradient_min", this.t("gradient_min"), this._input("gradient_min", "number", { step: "any" }), this.t("gradient_min_help")),
        this._field("gradient_max", this.t("gradient_max"), this._input("gradient_max", "number", { step: "any" }), this.t("gradient_max_help"))));
    }

    this._gradientBar = h("div", { class: "gradient-bar" });
    this._gradientMarker = h("div", { class: "gradient-marker" });
    this._gradientLabels = h("div", { class: "row between muted" });
    this._gradientNow = h("div", { class: "muted" });
    wrap.append(h("div", { class: "gradient-track" }, this._gradientBar, this._gradientMarker), this._gradientLabels, this._gradientNow);
    // Inputs re-render the bar on every keystroke without rebuilding the form.
    wrap.addEventListener("input", () => this._updateGradientBar());
    this._updateGradientBar();
    return wrap;
  }

  _rerenderGradient(wrap) {
    const parent = wrap.parentNode;
    if (!parent) return;
    this._renderColorBody(parent);
  }

  _pickGradient(name, wrap) {
    const f = this._form;
    if (name === "custom" && f.gradient !== "custom" && !f.gradient_stops.length) {
      // Start from what is on screen: the current preset, or a simple range.
      const stops = formStops(f) || formStops({ ...f, gradient: f.gradient in PRESETS ? f.gradient : "high_bad", gradient_min: 0, gradient_max: 100 });
      f.gradient_stops = stops.map(([value, color]) => ({ value: Math.round(value * 1000) / 1000, color: rgbToHex(color) }));
    }
    f.gradient = name;
    f._presetTouched = true;
    if (name !== "custom") this._suggestRange();
    this._rerenderGradient(wrap);
    this._schedulePreview();
  }

  _addStop(wrap) {
    const stops = this._form.gradient_stops;
    const last = stops[stops.length - 1];
    const prev = stops[stops.length - 2];
    const step = last && prev ? Number(last.value) - Number(prev.value) : 10;
    stops.push({ value: last ? Number(last.value) + (Number.isFinite(step) && step > 0 ? step : 10) : 0, color: last ? last.color : "#ffffff" });
    this._rerenderGradient(wrap);
    this._schedulePreview();
  }

  /** Fill an empty range from the entity's kind (°C, ppm, %…). */
  _suggestRange() {
    const f = this._form;
    if (f.gradient_min !== "" || f.gradient_max !== "") return;
    const hint = suggestion(this._shown());
    if (!hint) return;
    const [preset, low, high] = hint;
    if (f.color_mode === "gradient" && !f._presetTouched) f.gradient = preset;
    f.gradient_min = low;
    f.gradient_max = high;
  }

  _updateGradientBar() {
    if (!this._gradientBar) return;
    const stops = formStops(this._form);
    if (!stops) {
      this._gradientBar.style.background = "";
      this._gradientBar.classList.add("empty");
      this._gradientMarker.hidden = true;
      clear(this._gradientLabels);
      this._gradientNow.textContent = this.t("gradient_incomplete");
      return;
    }
    this._gradientBar.classList.remove("empty");
    this._gradientBar.style.background = cssGradient(stops);
    clear(this._gradientLabels);
    const low = stops[0][0];
    const high = stops[stops.length - 1][0];
    this._gradientLabels.append(h("span", {}, String(+low.toFixed(3))), h("span", {}, String(+high.toFixed(3))));
    const state = this._shown();
    const value = state ? Number(state.state) : NaN;
    if (!state || state.state === "" || !Number.isFinite(value)) {
      this._gradientMarker.hidden = true;
      this._gradientNow.textContent = state ? this.t("gradient_not_number") : "";
      return;
    }
    const ratio = Math.max(0, Math.min(1, (value - low) / (high - low)));
    this._gradientMarker.hidden = false;
    this._gradientMarker.style.left = `${(ratio * 100).toFixed(2)}%`;
    this._gradientMarker.style.background = rgbToHex(colorAt(stops, value));
    const unit = state.attributes?.unit_of_measurement || "";
    this._gradientNow.textContent = this.t("gradient_now", { value: `${state.state}${unit ? ` ${unit}` : ""}` });
  }

  _setMode(mode) {
    if (this._form.mode === mode) return;
    this._form.mode = mode;
    this._renderFields();
    this._refreshPreview();
  }

  _convert() {
    if (!this._preview.template) return;
    this._form.template = this._preview.template;
    this._setMode("template");
  }

  _schedulePreview() {
    clearTimeout(this._previewTimer);
    this._previewTimer = setTimeout(() => this._refreshPreview(), PREVIEW_DEBOUNCE);
  }

  _refreshPreview() {
    if (this._view.name !== "edit") return;
    const { kind, subentryId } = this._view;
    const message = { type: "awtrix_studio/preview", entry_id: this._entryId, kind, data: this._payload() };
    if (subentryId) message.subentry_id = subentryId;
    this._subscribe("preview", message, (event) => {
      this._preview = { pages: event.pages || [], error: event.error, detail: event.detail, template: event.template || null };
      if (this._pageIndex >= this._preview.pages.length) this._pageIndex = 0;
      this._restartCycle();
      this._drawPreview();
    });
  }

  _restartCycle() {
    clearInterval(this._cycleTimer);
    const count = this._preview.pages.length;
    if (count < 2) return;
    const seconds = this._view.kind === "app" && this._form.mode === "template" ? Number(this._form.page_interval) || 1.5 : 1.5;
    this._cycleTimer = setInterval(() => {
      this._pageIndex = (this._pageIndex + 1) % count;
      this._drawPreview();
    }, Math.max(500, seconds * 1000));
  }

  _setPreviewTab(id) {
    this._previewTab = id;
    Array.from(this._previewTabs.children).forEach((tab, i) => tab.setAttribute("aria-selected", ["sim", "real"][i] === id ? "true" : "false"));
    if (id === "real") this._subscribeScreen(); else this._stop("screen");
    this._drawPreview();
  }

  _drawPreview() {
    if (this._view.name !== "edit" || !this._previewCanvas) return;
    const { kind } = this._view;
    const pages = this._preview.pages;
    const page = pages[this._pageIndex] || pages[0];

    if (this._previewTab === "real") {
      const pixels = this._screen.pixels || new Array(WIDTH * HEIGHT).fill(null);
      const size = this._screen.pixels ? { width: this._screen.width, height: this._screen.height } : {};
      drawMatrix(this._previewCanvas, pixels, { ...this._cells(11, size.width || WIDTH), glow: true, ...size });
      this._previewNote.textContent = this._screen.pixels ? this.t("live_mirror") : this.t("live_waiting");
    } else if (kind === "indicator") {
      const grid = this._appGrid();
      const pixels = addIndicators(new Array(grid.width * grid.height).fill(null), page ? { [this._form.indicator]: page } : {}, grid.width, grid.height);
      drawMatrix(this._previewCanvas, pixels, { ...this._cells(11, grid.width * grid.scale), glow: true, ...grid });
      this._previewNote.textContent = this.t("simulated_note");
    } else {
      const grid = this._appGrid();
      const rendered = renderPage(page, grid);
      drawMatrix(this._previewCanvas, rendered.pixels, { ...this._cells(11, grid.width * grid.scale), glow: true, ...drawn(rendered) });
      this._previewNote.textContent = [rendered.overflow ? this.t("overflow_note") : this.t("simulated_note"),
        rendered.effect ? this.t("effect_not_simulated", { name: rendered.effect }) : ""].filter(Boolean).join(" ");
    }

    clear(this._pills);
    if (pages.length > 1) pages.forEach((_p, i) => this._pills.append(h("span", { class: `pill${i === this._pageIndex ? " active" : ""}` }, this.t("page_n", { n: i + 1 }))));

    if (this._preview.error) {
      this._previewStatus.textContent = this.t(`errors.${this._preview.error}`);
      this._previewStatus.className = "status error";
      this._previewDetail.textContent = this._preview.detail || "";
    } else {
      this._previewStatus.textContent = pages.length ? this.t("valid", { n: pages.length }) : this.t("valid_empty");
      this._previewStatus.className = "status ok";
      // The saved version may have been refused by the clock (AWTRIX NG says why).
      const refused = this._view.subentryId ? this._findItem(this._view.subentryId)?.clock_error : null;
      this._previewDetail.textContent = refused ? this.t("clock_refused_detail", { detail: refused }) : "";
    }
    this._json.textContent = page ? JSON.stringify(page, null, 2) : "—";
    this._generatedBox.hidden = !(this._form.mode === "simple" && this._preview.template);
    this._generated.textContent = this._preview.template || "";
  }

  _showErrors(errors, detail) {
    // An error about one entity of a line opens that entity first; the app's
    // own fields describe the first one, the others are `segments.<i>.<field>`.
    const f = this._form;
    const entries = Object.entries(errors || {}).map(([field, key]) => {
      const match = /^segments\.(\d+)\.(.+)$/.exec(field);
      if (match) return { segment: Number(match[1]) + 1, field: match[2], key };
      const segment = f.segments && SEGMENT_KEYS.includes(field) ? 0 : null;
      return { segment, field, key };
    });
    const inSegment = entries.find((e) => e.segment !== null);
    if (inSegment && !entries.some((e) => e.segment === f.segment)) this._selectSegment(inSegment.segment);
    Object.values(this._errors).forEach((el) => { el.textContent = ""; });
    let shown = false;
    entries.forEach(({ segment, field, key }) => {
      const target = segment === null || segment === f.segment ? this._errors[field] : null;
      const text = this.t(`errors.${key}`) + (detail && (key === "invalid_template" || key === "invalid_pages" || key === "payload_too_large") ? ` ${detail}` : "");
      if (target) {
        target.textContent = text;
        shown = true;
        const group = target.closest("details");
        if (group) group.open = true;
      } else {
        this._saveFeedback.textContent = text;
      }
    });
    if (shown) this._saveFeedback.textContent = "";
  }

  async _save() {
    const { kind, subentryId } = this._view;
    const message = kind === "notification" ? { type: "awtrix_studio/notification/save", data: this._payload() }
      : { type: "awtrix_studio/save", kind, data: this._payload() };
    if (subentryId) message.subentry_id = subentryId;
    const result = await this._call(message);
    if (!result) return;
    if (result.errors) { this._showErrors(result.errors, result.detail); return; }
    this._showOverview();
    this._toast(this.t("saved_toast"));
  }

  async _delete() {
    const { item, kind } = this._view;
    const name = this._itemLabel(item);
    if (!(await this._confirm(this.t("delete_confirm", { name }), this.t("delete"), true))) return;
    const result = await this._call({ type: "awtrix_studio/delete", subentry_id: item.subentry_id });
    if (result !== null) {
      this._showOverview();
      this._toast(this.t("deleted", { name }));
    }
  }

  async _test() {
    const { kind, subentryId } = this._view;
    const data = this._payload();
    if (kind === "app" && !subentryId && !data.app_name) { this._showErrors({ app_name: "invalid_app_name" }); return; }
    const message = kind === "notification" ? { type: "awtrix_studio/notification/test", data }
      : { type: "awtrix_studio/test", kind, data, page: this._pageIndex };
    if (subentryId) message.subentry_id = subentryId;
    const result = await this._call(message);
    if (!result) return;
    if (result.errors) {
      this._showErrors(result.errors, result.detail);
      // Shown here too: the form's own message may be out of sight.
      const key = Object.values(result.errors)[0];
      this._testFeedback.textContent = `${this.t(`errors.${key}`)}${result.detail ? ` ${result.detail}` : ""}`;
      return;
    }
    this._testFeedback.textContent = this.t("test_sent");
    setTimeout(() => { this._testFeedback.textContent = ""; }, 4000);
  }
}

if (!customElements.get("awtrix-studio-panel")) {
  customElements.define("awtrix-studio-panel", AwtrixStudioPanel);
}
