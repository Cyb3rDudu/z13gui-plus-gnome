// Copyright 2026 NA Research. Licensed under the Apache License, Version 2.0.
// Z13 Control top-bar menu. A thin client of the z13-control system daemon:
// every change goes over D-Bus and is authorised by polkit there, so this
// extension holds no privileges and keeps no state of its own.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Cairo from 'cairo';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

const APP_NAME = 'io.github.Z13Control.Gui';
const APP_PATH = '/io/github/Z13Control/Gui';
const BUS_NAME = 'io.github.Z13Control';
const OBJECT_PATH = '/io/github/Z13Control';
const INTERFACE = 'io.github.Z13Control1';
const APP_ID = 'io.github.Z13Control.Gui.desktop';

// The daemon lives on the system bus; a development daemon on the session bus
// is reached the same way the app and the `z13` command reach it.
const DAEMON_ON_SESSION = GLib.getenv('Z13CONTROL_BUS') === 'session';

const PROFILE_ICONS = {
    quiet: 'power-profile-power-saver-symbolic',
    balanced: 'power-profile-balanced-symbolic',
    performance: 'power-profile-performance-symbolic',
};
const MODES = ['static', 'breathe', 'cycle', 'rainbow', 'strobe'];
const SPEEDS = ['slow', 'normal', 'fast'];
const COLORS = ['ff0030', 'ff0000', 'ff6000', 'ffd000', '00ff00', '00ffff', '0080ff', '0000ff', '8000ff', 'ff00ff', 'ffffff'];
const BRIGHTNESS = ['Off', 'Low', 'Medium', 'High'];
const TDP_PRESETS = [
    ['Eco', [35, 45, 55], 'power-profile-power-saver-symbolic'],
    ['Balanced', [55, 70, 80], 'power-profile-balanced-symbolic'],
    ['High', [70, 86, 90], 'power-profile-performance-symbolic'],
    ['Max', null, 'weather-storm-symbolic'],
];
// Fan choices carry the power profiles' names and icons: they match each other.
const FAN_CHOICES = [
    ['silent', 'Quiet', 'power-profile-power-saver-symbolic'],
    ['balanced', 'Balanced', 'power-profile-balanced-symbolic'],
    ['aggressive', 'Performance', 'power-profile-performance-symbolic'],
];
const FAN_TITLES = Object.fromEntries(FAN_CHOICES.map(([k, t]) => [k, t]));
const ZONE_ICONS = {keyboard: 'input-keyboard-symbolic', lightbar: 'display-brightness-symbolic'};
const CHARGE_PRESETS = [60, 80, 100];
// The kernel's energy preferences, in the order the daemon publishes them.
const EPP_TITLES = {'default': 'Default', performance: 'Performance',
                    balance_performance: 'Favour speed', balance_power: 'Favour battery',
                    power: 'Power saver'};
const EPP_ICONS = {'default': 'emblem-system-symbolic', performance: 'power-profile-performance-symbolic',
                   balance_performance: 'power-profile-balanced-symbolic',
                   balance_power: 'power-profile-power-saver-symbolic',
                   power: 'battery-level-30-symbolic'};
// The GPU's clock policy: the driver's own choice, or held at either end.
const GPU_TITLES = {auto: 'Auto', low: 'Low', high: 'High'};
const GPU_ICONS = {auto: 'emblem-system-symbolic', low: 'power-profile-power-saver-symbolic',
                   high: 'power-profile-performance-symbolic'};
const CPU_STEP_MHZ = 100;

// The shared theme setting: an accent applied on top of the shell's own.
const ACCENTS = {blue: '3584e4', teal: '2190a4', green: '3a944a', yellow: 'c88800', orange: 'ed5b00',
    red: 'e62d42', pink: 'd56199', purple: '9141ac', slate: '6f8396'};
let ACCENT = null;          // 'rrggbb' override, or null to follow the shell

function accentOf(theme) {
    const a = theme?.accent;
    if (!a || a === 'system')
        return null;
    return ACCENTS[a] ?? (/^[0-9a-f]{6}$/i.test(a) ? a : null);
}

/** Inline accent for a checked button, or clear it to let the stylesheet rule. */
function styleChecked(actor, on) {
    actor.set_style(on && ACCENT ? `background-color: #${ACCENT}; color: #ffffff;` : null);
}

const TEMP_MAX = 100;       // Tjmax of the APU: the ring is full at this temperature
const FAN_MAX_RPM = 6500;   // the fans' top speed, for the gauge
const POWER_MAX = 93;       // watts: the highest fast-boost limit (PL3); the gauge is only a guide

const TELEMETRY_OPEN_S = 2;
const TELEMETRY_CLOSED_S = 5;
const GPU_APPS_S = 3;       // how often the GPU memory card is read while the menu is open
const GPU_APPS_SHOWN = 5;
const COMMIT_DELAY_MS = 450;

// When the screen blanks and the computer sleeps: GNOME's own settings, the same
// as Settings > Power and the app's System page, so all three always agree.
// Keeping the computer awake sets all three to never and remembers what they
// were in a file the app reads too. This mirrors z13control/gui/sleep.py.
const SLEEP_POWER = 'org.gnome.settings-daemon.plugins.power';
const SLEEP_SESSION = 'org.gnome.desktop.session';
const SLEEP_SOURCES = ['ac', 'battery'];
const BLANK_CHOICES = [0, 60, 120, 300, 600, 900, 1800];
const SLEEP_CHOICES = {ac: [0, 900, 1800, 3600, 7200], battery: [0, 600, 900, 1800, 3600]};
const KEEP_AWAKE_FILE = GLib.build_filenamev([GLib.get_user_config_dir(), 'z13-control', 'keep-awake.json']);

function sleepLabel(seconds, compact = false) {
    if (!seconds)
        return 'Never';
    const [n, unit] = seconds % 3600 === 0 ? [seconds / 3600, 'h']
        : seconds % 60 === 0 ? [seconds / 60, 'min'] : [seconds, 's'];
    return compact ? `${n}${unit.charAt(0)}` : `${n} ${unit}`;
}

// The machine's own value joins the list, so a choice made in GNOME Settings
// is never shown as nothing chosen.
const sleepChoices = (base, current) => [...new Set([...base, current])].sort((a, b) => a - b);

class SleepSettings {
    constructor() {
        const source = Gio.SettingsSchemaSource.get_default();
        this.available = Boolean(source?.lookup(SLEEP_POWER, true) && source?.lookup(SLEEP_SESSION, true));
        this._ids = [];
        if (!this.available)
            return;
        this.power = new Gio.Settings({schema_id: SLEEP_POWER});
        this.session = new Gio.Settings({schema_id: SLEEP_SESSION});
    }

    connect(callback) {
        for (const s of [this.power, this.session])
            this._ids.push([s, s.connect('changed', () => callback())]);
    }

    disconnect() {
        for (const [s, id] of this._ids)
            s.disconnect(id);
        this._ids = [];
    }

    blank() {
        return this.session.get_uint('idle-delay');
    }

    sleepAfter(source) {
        if (this.power.get_string(`sleep-inactive-${source}-type`) === 'nothing')
            return 0;
        return this.power.get_int(`sleep-inactive-${source}-timeout`);
    }

    keepAwake() {
        return GLib.file_test(KEEP_AWAKE_FILE, GLib.FileTest.EXISTS);
    }

    setBlank(seconds) {
        this.setKeepAwake(false);
        this.session.set_uint('idle-delay', seconds);
    }

    setSleepAfter(source, seconds) {
        this.setKeepAwake(false);
        const type = `sleep-inactive-${source}-type`;
        if (!seconds) {
            this.power.set_string(type, 'nothing');
            return;
        }
        this.power.set_int(`sleep-inactive-${source}-timeout`, seconds);
        // Hibernate or shut down, if someone chose that, stays what happens.
        if (this.power.get_string(type) === 'nothing')
            this.power.set_string(type, 'suspend');
    }

    setKeepAwake(on) {
        if (on === this.keepAwake())
            return;
        if (on) {
            const saved = {idle_delay: this.session.get_uint('idle-delay')};
            for (const src of SLEEP_SOURCES)
                saved[`${src}_type`] = this.power.get_string(`sleep-inactive-${src}-type`);
            GLib.mkdir_with_parents(GLib.path_get_dirname(KEEP_AWAKE_FILE), 0o700);
            GLib.file_set_contents(KEEP_AWAKE_FILE, JSON.stringify(saved));
            for (const src of SLEEP_SOURCES)
                this.power.set_string(`sleep-inactive-${src}-type`, 'nothing');
            this.session.set_uint('idle-delay', 0);
            return;
        }
        let saved = {};
        try {
            const [, bytes] = GLib.file_get_contents(KEEP_AWAKE_FILE);
            saved = JSON.parse(new TextDecoder().decode(bytes));
        } catch (e) {
            saved = {};
        }
        // Only what the switch itself changed: a setting someone has changed
        // since is theirs, and stays.
        for (const src of SLEEP_SOURCES) {
            const type = `sleep-inactive-${src}-type`;
            if (typeof saved[`${src}_type`] === 'string' && this.power.get_string(type) === 'nothing')
                this.power.set_string(type, saved[`${src}_type`]);
        }
        if (Number.isInteger(saved.idle_delay) && saved.idle_delay >= 0 && this.session.get_uint('idle-delay') === 0)
            this.session.set_uint('idle-delay', saved.idle_delay);
        GLib.unlink(KEEP_AWAKE_FILE);
    }
}

// The computer-fan icon the app installs, with the wind icon standing in where
// the menu runs without it (a per-user install of the menu alone).
const fanIcon = () => new Gio.ThemedIcon({names: ['z13-fan-symbolic', 'weather-windy-symbolic']});

// A name with fallbacks, for icons only some icon themes carry.
const themedIcon = (...names) => new Gio.ThemedIcon({names});
const cpuIcon = () => themedIcon('org.gnome.SystemMonitor-symbolic', 'utilities-system-monitor-symbolic',
    'computer-symbolic');
const npuIcon = () => themedIcon('computer-chip-symbolic', 'org.gnome.SystemMonitor-symbolic',
    'utilities-system-monitor-symbolic');
const scienceIcon = () => themedIcon('applications-science-symbolic', 'video-display-symbolic');
const ramIcon = () => themedIcon('drive-harddisk-system-symbolic', 'drive-harddisk-solidstate-symbolic');
const speedIcon = () => themedIcon('speedometer-symbolic', 'power-profile-performance-symbolic');
const netIcon = () => themedIcon('network-transmit-receive-symbolic', 'network-wired-symbolic');
const diskIcon = () => themedIcon('drive-harddisk-symbolic', 'drive-harddisk-solidstate-symbolic');
const videoIcon = () => themedIcon('camera-video-symbolic', 'video-x-generic-symbolic');
const waitIcon = () => themedIcon('hourglass-symbolic', 'preferences-system-time-symbolic');

/** The icon for one of the other temperature sensors, by what it is. */
function sensorIcon(sensor) {
    const what = `${sensor.name ?? ''} ${sensor.label ?? ''}`.toLowerCase();
    if (/nvme|ssd|disk/.test(what))
        return 'drive-harddisk-solidstate-symbolic';
    if (/wi-?fi|wlan|phy|mt79|iwl|ath/.test(what))
        return 'network-wireless-symbolic';
    if (/ethernet|r8169|r8125|igc|eth/.test(what))
        return 'network-wired-symbolic';
    return 'dialog-information-symbolic';
}

const title = s => s.charAt(0).toUpperCase() + s.slice(1);
const fmt = (v, unit, digits = 0) => (v === null || v === undefined ? '—' : `${v.toFixed(digits)}${unit}`);
const has = v => v !== null && v !== undefined;
// Bytes as the unit that reads best: '512 MiB', '61.3 GiB'.
const size = n => (!has(n) ? '—' : n < 1024 ** 3 ? `${Math.round(n / 1024 ** 2)} MiB` : `${(n / 1024 ** 3).toFixed(1)} GiB`);
const ratio = (a, b) => (has(a) && b ? a / b : null);
const mhzText = v => (v ? `${Math.round(v)} MHz` : '—');
const joined = (...parts) => parts.filter(Boolean).join(' · ');
// A rate in decimal units, as a network or a drive is rated: '312 kB/s', '1.3 GB/s'.
function rateText(n) {
    if (!has(n))
        return '—';
    const [v, unit] = n >= 1e9 ? [n / 1e9, 'GB/s'] : n >= 1e6 ? [n / 1e6, 'MB/s'] : n >= 1e3 ? [n / 1e3, 'kB/s'] : [n, 'B/s'];
    return `${v < 10 && unit !== 'B/s' ? v.toFixed(1) : Math.round(v)} ${unit}`;
}

// ------------------------------------------------------------------ widgets

function heading(text) {
    const item = new PopupMenu.PopupMenuItem(text, {reactive: false, can_focus: false});
    item.label.add_style_class_name('z13-heading');
    return item;
}

/** A labelled slider over an integer range; onCommit fires once the value settles. */
const SliderItem = GObject.registerClass(
class SliderItem extends PopupMenu.PopupBaseMenuItem {
    _init(label, min, max, step, format, onCommit) {
        super._init({activate: false, can_focus: false});
        this.track_hover = false;
        this._min = min;
        this._max = max;
        this._step = step;
        this._format = format;
        this._onCommit = onCommit;
        this._syncing = false;
        this._dragging = false;
        this._commitId = 0;
        this.onChange = null;

        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, style_class: 'z13-slider-box'});
        const row = new St.BoxLayout({x_expand: true});
        row.add_child(new St.Label({text: label, x_expand: true}));
        this._valueLabel = new St.Label({style_class: 'z13-slider-value'});
        row.add_child(this._valueLabel);
        box.add_child(row);

        this.slider = new Slider(0);
        this.slider.accessible_name = label;
        const bin = new St.Bin({child: this.slider, reactive: true, can_focus: true, x_expand: true});
        box.add_child(bin);
        this.add_child(box);

        this.slider.connect('drag-begin', () => (this._dragging = true));
        this.slider.connect('drag-end', () => {
            this._dragging = false;
            this._scheduleCommit(0);
        });
        this.slider.connect('notify::value', () => {
            if (this._syncing)
                return;
            this._valueLabel.text = this._format(this.value);
            this.onChange?.(this.value);
            if (!this._dragging)
                this._scheduleCommit(COMMIT_DELAY_MS); // scroll wheel / keyboard
        });
    }

    get value() {
        const raw = this._min + this.slider.value * (this._max - this._min);
        return Math.min(this._max, Math.max(this._min, Math.round(raw / this._step) * this._step));
    }

    get busy() {
        return this._dragging || this._commitId !== 0;
    }

    setRange(min, max) {
        this._min = min;
        this._max = Math.max(max, min + 1);
    }

    setValue(v) {
        this._syncing = true;
        this.slider.value = (v - this._min) / (this._max - this._min);
        this._valueLabel.text = this._format(v);
        this._syncing = false;
    }

    _scheduleCommit(delay) {
        if (this._commitId)
            GLib.source_remove(this._commitId);
        this._commitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._commitId = 0;
            this._onCommit(this.value);
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        if (this._commitId)
            GLib.source_remove(this._commitId);
        this._commitId = 0;
        super.destroy();
    }
});

/** Wrap a plain widget as a non-reactive menu row. */
function plain(child) {
    const item = new PopupMenu.PopupBaseMenuItem({activate: false, can_focus: false});
    item.track_hover = false;
    item.add_child(child);
    return item;
}

/** Pill buttons; one (or none) is highlighted. Vertical stacks fill the width. */
const Chips = GObject.registerClass(
class Chips extends St.BoxLayout {
    _init(onPick, vertical = false) {
        super._init({style_class: vertical ? 'z13-chips-stack' : 'z13-chips', x_expand: true,
            orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL});
        this._onPick = onPick;
        this._vertical = vertical;
        this._buttons = new Map();
        this._keys = '';
    }

    setChoices(choices) { // [[key, label], ...]
        const keys = JSON.stringify(choices);
        if (keys === this._keys)
            return;
        this._keys = keys;
        this.destroy_all_children();
        this._buttons.clear();
        for (const [key, label] of choices) {
            const b = new St.Button({label, style_class: 'z13-chip', can_focus: true, x_expand: this._vertical});
            b.connect('clicked', () => this._onPick(key));
            this.add_child(b);
            this._buttons.set(key, b);
        }
    }

    setActive(key) {
        for (const [k, b] of this._buttons) {
            b.checked = k === key;
            styleChecked(b, k === key);
        }
    }
});

const ChipsItem = GObject.registerClass(
class ChipsItem extends PopupMenu.PopupBaseMenuItem {
    _init(onPick) {
        super._init({activate: false, can_focus: false});
        this.track_hover = false;
        this.chips = new Chips(onPick);
        this.add_child(this.chips);
    }

    setChoices(choices) {
        this.chips.setChoices(choices);
    }

    setActive(key) {
        this.chips.setActive(key);
    }
});

const SwatchesItem = GObject.registerClass(
class SwatchesItem extends PopupMenu.PopupBaseMenuItem {
    _init(onPick) {
        super._init({activate: false, can_focus: false});
        this.track_hover = false;
        const box = new St.BoxLayout({style_class: 'z13-swatches', x_expand: true});
        this._buttons = COLORS.map(hex => {
            const b = new St.Button({style_class: 'z13-swatch', style: `background-color: #${hex};`, can_focus: true});
            b.accessible_name = `#${hex}`;
            b.connect('clicked', () => onPick(hex));
            box.add_child(b);
            return [hex, b];
        });
        this.add_child(box);
    }

    setActive(hex) {
        for (const [h, b] of this._buttons) {
            b.checked = h === hex;
            b.set_style(`background-color: #${h};` + (h === hex && ACCENT ? ` border-color: #${ACCENT};` : ''));
        }
    }
});

// ---------------------------------------------------------------- dashboard

const LEVELS = ['', 'warm', 'hot'];

function setLevel(actor, level) {
    for (const l of LEVELS) {
        if (l)
            actor.remove_style_class_name(l);
    }
    if (LEVELS[level])
        actor.add_style_class_name(LEVELS[level]);
}

const clamp01 = f => (f === null || f === undefined || Number.isNaN(f) ? 0 : Math.min(1, Math.max(0, f)));
const rgba = (cr, c, alpha = c.alpha / 255) => cr.setSourceRGBA(c.red / 255, c.green / 255, c.blue / 255, alpha);

/** The text colour of the surrounding menu (the area's own colour is the accent). */
function textColor(actor) {
    return (actor.get_parent() ?? actor).get_theme_node().get_foreground_color();
}

/** Thin horizontal gauge; fraction 0..1, level 0 (normal) 1 (warm) 2 (hot), optional marker. */
const Bar = GObject.registerClass(
class Bar extends St.DrawingArea {
    _init(params = {}) {
        super._init({style_class: 'z13-bar', x_expand: true, ...params});
        this._fraction = 0;
        this._level = 0;
        this._marker = null;
        this.connect('repaint', () => this._draw());
    }

    set(fraction, level = 0) {
        fraction = clamp01(fraction);
        level = Math.min(2, Math.max(0, level));
        if (fraction === this._fraction && level === this._level && this._accent === ACCENT)
            return;
        this._accent = ACCENT;
        this._fraction = fraction;
        this._level = level;
        setLevel(this, level);
        this.set_style(level === 0 && ACCENT ? `color: #${ACCENT};` : null);
        this.queue_repaint();
    }

    setMarker(fraction) {
        fraction = fraction === null ? null : clamp01(fraction);
        if (fraction === this._marker)
            return;
        this._marker = fraction;
        this.queue_repaint();
    }

    _draw() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const fg = this.get_theme_node().get_foreground_color();
        const r = h / 2;
        const track = (x, width) => {
            cr.newSubPath();
            cr.arc(x + r, r, r, Math.PI / 2, Math.PI * 1.5);
            cr.arc(x + width - r, r, r, -Math.PI / 2, Math.PI / 2);
            cr.closePath();
        };
        rgba(cr, fg, 0.16);
        track(0, w);
        cr.fill();
        if (this._fraction > 0) {
            rgba(cr, fg);
            track(0, Math.max(h, w * this._fraction));
            cr.fill();
        }
        if (this._marker !== null) {
            const x = Math.round(w * this._marker);
            rgba(cr, textColor(this), 0.9);
            cr.rectangle(Math.min(w - 2, Math.max(0, x - 1)), 0, 2, h);
            cr.fill();
        }
        cr.$dispose();
    }
});

/** Ring gauge with a value in the middle. */
const Ring = GObject.registerClass(
class Ring extends St.Widget {
    _init() {
        super._init({style_class: 'z13-ring', layout_manager: new Clutter.BinLayout()});
        this._fraction = 0;
        this._area = new St.DrawingArea({style_class: 'z13-ring-area', x_expand: true, y_expand: true});
        this._area.connect('repaint', () => this._draw());
        this.add_child(this._area);
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this.value = new St.Label({style_class: 'z13-ring-value', x_align: Clutter.ActorAlign.CENTER});
        this.caption = new St.Label({style_class: 'z13-ring-caption', x_align: Clutter.ActorAlign.CENTER});
        box.add_child(this.value);
        box.add_child(this.caption);
        this.add_child(box);
    }

    set(fraction, level = 0) {
        setLevel(this._area, level);
        this._area.set_style(level === 0 && ACCENT ? `color: #${ACCENT};` : null);
        this._fraction = clamp01(fraction);
        this._area.queue_repaint();
    }

    _draw() {
        const cr = this._area.get_context();
        const [w, h] = this._area.get_surface_size();
        const fg = this._area.get_theme_node().get_foreground_color();
        const thick = Math.max(4, Math.round(Math.min(w, h) * 0.11));
        const radius = Math.min(w, h) / 2 - thick / 2;
        const start = Math.PI * 0.75, sweep = Math.PI * 1.5;
        cr.setLineWidth(thick);
        cr.setLineCap(Cairo.LineCap.ROUND);
        rgba(cr, fg, 0.16);
        cr.arc(w / 2, h / 2, radius, start, start + sweep);
        cr.stroke();
        if (this._fraction > 0) {
            rgba(cr, fg);
            cr.arc(w / 2, h / 2, radius, start, start + sweep * this._fraction);
            cr.stroke();
        }
        cr.$dispose();
    }
});

/** The caption row of a card: an icon (a name, or a GIcon for one with a fallback) and a caption. */
function cardRow(iconName, caption) {
    const row = new St.BoxLayout({style_class: 'z13-tile-row', x_expand: true});
    const icon = typeof iconName === 'string' ? {icon_name: iconName} : {gicon: iconName};
    row.add_child(new St.Icon({...icon, style_class: 'z13-tile-icon', y_align: Clutter.ActorAlign.CENTER}));
    row.add_child(new St.Label({text: caption, style_class: 'z13-tile-caption', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
    return row;
}

const CORE_WARM = [0xe5, 0xa5, 0x0a];
const CORE_HOT = [0xe0, 0x1b, 0x24];

/** One small bar per core, as tall as the core is busy, coloured by load. */
const CoreStrip = GObject.registerClass(
class CoreStrip extends St.DrawingArea {
    _init() {
        super._init({style_class: 'z13-cores', x_expand: true});
        this._busy = [];
        this.connect('repaint', () => this._draw());
    }

    set(busy) { // [percent or null, ...]
        const key = busy.map(b => (has(b) ? Math.round(b) : -1));
        if (key.join() === this._busy.join() && this._accent === ACCENT)
            return;
        this._busy = key;
        this._accent = ACCENT;
        this.set_style(ACCENT ? `color: #${ACCENT};` : null);
        this.queue_repaint();
    }

    _draw() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const fg = this.get_theme_node().get_foreground_color();
        const n = this._busy.length;
        if (n) {
            const gap = Math.max(1, Math.round(w / n * 0.25));
            const bw = (w - gap * (n - 1)) / n;
            this._busy.forEach((b, i) => {
                const x = i * (bw + gap);
                rgba(cr, fg, 0.16);
                cr.rectangle(x, 0, bw, h);
                cr.fill();
                if (b <= 0)
                    return;
                const c = b >= 95 ? CORE_HOT : b >= 75 ? CORE_WARM : null;
                if (c)
                    cr.setSourceRGBA(c[0] / 255, c[1] / 255, c[2] / 255, 1);
                else
                    rgba(cr, fg);
                const bh = Math.max(1, h * Math.min(100, b) / 100);
                cr.rectangle(x, h - bh, bw, bh);
                cr.fill();
            });
        }
        cr.$dispose();
    }
});

/** A card with a caption, a value and a gauge (or, for the cores, a strip of them). */
const Tile = GObject.registerClass(
class Tile extends St.BoxLayout {
    _init(iconName, caption, {strip = false, barClass = ''} = {}) {
        super._init({orientation: Clutter.Orientation.VERTICAL, style_class: 'z13-tile', x_expand: true});
        const row = cardRow(iconName, caption);
        this.caption = row.get_child_at_index(1);
        this.value = new St.Label({style_class: 'z13-tile-value', y_align: Clutter.ActorAlign.CENTER});
        row.add_child(this.value);
        this.add_child(row);
        this.bar = new Bar();
        if (barClass)
            this.bar.add_style_class_name(barClass);
        this.add_child(this.bar);
        this.strip = strip ? new CoreStrip() : null;
        if (this.strip)
            this.add_child(this.strip);
        this.detail = new St.Label({style_class: 'z13-tile-detail'});
        this.add_child(this.detail);
    }

    setCaption(text) {
        if (this.caption.text !== text)
            this.caption.text = text;
    }

    /**
     * A null fraction is a reading with nothing to measure it against: no gauge;
     * its level then colours the value. cores: per-core load for the strip.
     */
    set(text, fraction, level = 0, detail = '', cores = null) {
        this.value.text = text;
        this.bar.visible = fraction !== null && !this.strip;
        this.bar.set(fraction, level);
        setLevel(this.value, fraction === null ? level : 0);
        this.strip?.set(cores ?? []);
        this.detail.text = detail;
        this.detail.visible = detail !== '';
    }
});

/** A card listing the machine's other temperature sensors, two to a row. */
const SensorsCard = GObject.registerClass(
class SensorsCard extends St.BoxLayout {
    _init() {
        super._init({orientation: Clutter.Orientation.VERTICAL, style_class: 'z13-tile z13-sensors', x_expand: true});
        this.add_child(cardRow('dialog-information-symbolic', CARDS.sensors));
        // Spacing on the layout itself: the two columns would otherwise touch.
        this._layout = new Clutter.GridLayout({column_homogeneous: true, column_spacing: 16, row_spacing: 2});
        this._grid = new St.Widget({layout_manager: this._layout, x_expand: true});
        this.add_child(this._grid);
        this._values = [];
        this._keys = '';
        this.empty = true;     // nothing to show until a reading lists a sensor
    }

    set(sensors) { // [{name, label, temp}, ...]
        const keys = JSON.stringify(sensors.map(s => [s.name, s.label]));
        if (keys !== this._keys) {
            this._keys = keys;
            this._grid.destroy_all_children();
            this._values = sensors.map((s, i) => {
                const row = new St.BoxLayout({style_class: 'z13-sensor', x_expand: true});
                row.add_child(new St.Icon({icon_name: sensorIcon(s), style_class: 'z13-sensor-icon',
                    y_align: Clutter.ActorAlign.CENTER}));
                row.add_child(new St.Label({text: s.label || s.name, style_class: 'z13-sensor-label',
                    x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
                const value = new St.Label({style_class: 'z13-sensor-value', y_align: Clutter.ActorAlign.CENTER});
                row.add_child(value);
                this._layout.attach(row, i % 2, Math.floor(i / 2), 1, 1);
                return value;
            });
        }
        sensors.forEach((s, i) => {
            const v = this._values[i];
            v.text = has(s.temp) ? `${Math.round(s.temp)}°` : '—';
            setLevel(v, tempLevel(s.temp));
        });
        this.empty = sensors.length === 0;
    }
});

/** What holds GPU memory, the most first: the question when a model will not load. */
const GpuAppsCard = GObject.registerClass(
class GpuAppsCard extends St.BoxLayout {
    _init() {
        super._init({orientation: Clutter.Orientation.VERTICAL, style_class: 'z13-tile z13-gpu-apps', x_expand: true});
        const header = cardRow(scienceIcon(), CARDS.gpu_apps);
        this._free = new St.Label({style_class: 'z13-tile-detail', y_align: Clutter.ActorAlign.CENTER});
        header.add_child(this._free);
        this.add_child(header);
        this._list = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'z13-apps', x_expand: true});
        this.add_child(this._list);
        this._rows = null;
        this.empty = false;
        this.set(null);
    }

    /**
     * g: GetGpuProcesses, or null before the first reply. gpuLabels: GPU id ->
     * its label when there is more than one GPU, so each row says which it uses.
     */
    set(g, gpuLabels = null) {
        this._free.text = has(g?.gpu_mem_free) ? `${size(g.gpu_mem_free)} free for models` : '';
        const procs = [...(g?.processes ?? [])].sort((a, b) => (b.total ?? 0) - (a.total ?? 0));
        const onGpus = p => (gpuLabels ? (p.gpus ?? []).map(id => gpuLabels.get(id) ?? id).join(', ') : '');
        const rows = procs.slice(0, GPU_APPS_SHOWN).map(p => [p.name || `PID ${p.pid}`, onGpus(p),
            has(p.busy) ? `${Math.round(p.busy)}%` : '', size(p.total)]);
        if (procs.length > GPU_APPS_SHOWN) {
            const rest = procs.slice(GPU_APPS_SHOWN).reduce((n, p) => n + (p.total ?? 0), 0);
            rows.push([`${procs.length - GPU_APPS_SHOWN} more`, '', '', size(rest)]);
        }
        if (!rows.length)
            rows.push([g ? 'Nothing holds GPU memory' : 'Reading…', '', '', '']);
        // Rebuilt only when what it says changes, so a steady list never flickers.
        const key = JSON.stringify(rows);
        if (key === this._rows)
            return;
        this._rows = key;
        this._list.destroy_all_children();
        for (const [name, gpu, busy, total] of rows) {
            const row = new St.BoxLayout({style_class: 'z13-app', x_expand: true});
            if (total)
                row.add_child(new St.Icon({icon_name: 'application-x-executable-symbolic', style_class: 'z13-sensor-icon',
                    y_align: Clutter.ActorAlign.CENTER}));
            row.add_child(new St.Label({text: name, style_class: 'z13-sensor-label', x_expand: true,
                y_align: Clutter.ActorAlign.CENTER}));
            if (gpu)
                row.add_child(new St.Label({text: gpu, style_class: 'z13-app-gpu', y_align: Clutter.ActorAlign.CENTER}));
            if (busy)
                row.add_child(new St.Label({text: busy, style_class: 'z13-app-busy', y_align: Clutter.ActorAlign.CENTER}));
            if (total)
                row.add_child(new St.Label({text: total, style_class: 'z13-sensor-value', y_align: Clutter.ActorAlign.CENTER}));
            this._list.add_child(row);
        }
    }
});

/** Equal-width columns. */
function grid(children, columns, styleClass) {
    const layout = new Clutter.GridLayout({column_homogeneous: true});
    const w = new St.Widget({layout_manager: layout, style_class: styleClass, x_expand: true});
    children.forEach((c, i) => layout.attach(c, i % columns, Math.floor(i / columns), 1, 1));
    return w;
}

/** Icon buttons in equal columns; the active one(s) filled with the accent colour. */
const IconPicker = GObject.registerClass(
class IconPicker extends PopupMenu.PopupBaseMenuItem {
    _init(onPick, {perRow = 4, toggle = false} = {}) {
        super._init({activate: false, can_focus: false});
        this.track_hover = false;
        this._onPick = onPick;
        this._perRow = perRow;
        this._toggle = toggle;
        this._box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'z13-picker', x_expand: true});
        this.add_child(this._box);
        this._buttons = new Map();
        this._keys = '';
    }

    setChoices(choices) { // [[key, label, icon], ...]
        const keys = JSON.stringify(choices);
        if (keys === this._keys)
            return;
        this._keys = keys;
        this._box.destroy_all_children();
        this._buttons.clear();
        const perRow = Math.min(this._perRow, choices.length);
        for (let i = 0; i < choices.length; i += perRow) {
            const buttons = choices.slice(i, i + perRow).map(([key, label, icon]) => {
                const content = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_align: Clutter.ActorAlign.CENTER});
                content.add_child(new St.Icon({icon_name: icon, style_class: 'z13-picker-icon', x_align: Clutter.ActorAlign.CENTER}));
                content.add_child(new St.Label({text: label, style_class: 'z13-picker-label', x_align: Clutter.ActorAlign.CENTER}));
                const b = new St.Button({style_class: 'z13-picker-button', can_focus: true, x_expand: true, child: content});
                b.accessible_name = label;
                b.connect('clicked', () => this._onPick(key, !b.checked));
                this._buttons.set(key, b);
                return b;
            });
            this._box.add_child(grid(buttons, perRow, 'z13-picker-row'));
        }
    }

    setActive(key) {
        for (const [k, b] of this._buttons) {
            b.checked = k === key;
            styleChecked(b, k === key);
        }
    }

    setActiveSet(keys) {
        for (const [k, b] of this._buttons) {
            b.checked = keys.includes(k);
            styleChecked(b, keys.includes(k));
        }
    }
});

const CURVE_T_MIN = 20, CURVE_T_MAX = 100;

/** The fan curve as a graph, with the enforced floor and the live temperature. */
const FanCurveArea = GObject.registerClass(
class FanCurveArea extends St.DrawingArea {
    _init() {
        super._init({style_class: 'z13-curve', x_expand: true});
        this._curve = null;
        this._floor = null;
        this._temp = null;
        this.connect('repaint', () => this._draw());
    }

    set(curve, floor) {
        this._curve = curve;
        this._floor = floor;
        this.set_style(ACCENT ? `color: #${ACCENT};` : null);
        this.queue_repaint();
    }

    setTemp(t) {
        if (t !== this._temp) {
            this._temp = t;
            this.queue_repaint();
        }
    }

    _draw() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const accent = this.get_theme_node().get_foreground_color();
        const text = textColor(this);
        const left = 4, right = w - 4, top = 8, bottom = h - 14;
        const px = t => left + (right - left) * clamp01((t - CURVE_T_MIN) / (CURVE_T_MAX - CURVE_T_MIN));
        const py = pwm => bottom - (bottom - top) * clamp01(pwm / 255);

        cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
        cr.setFontSize(9);
        cr.setLineWidth(1);
        for (const t of [40, 60, 80]) {
            rgba(cr, text, 0.12);
            cr.moveTo(px(t) + 0.5, top);
            cr.lineTo(px(t) + 0.5, bottom);
            cr.stroke();
            rgba(cr, text, 0.55);
            cr.moveTo(px(t) - 8, h - 3);
            cr.showText(`${t}°`);
        }
        for (const pwm of [0, 128, 255]) {
            rgba(cr, text, 0.12);
            cr.moveTo(left, py(pwm) + 0.5);
            cr.lineTo(right, py(pwm) + 0.5);
            cr.stroke();
        }

        const path = (pts, close) => {
            pts.forEach(([t, pwm], i) => (i ? cr.lineTo(px(t), py(pwm)) : cr.moveTo(px(t), py(pwm))));
            const last = pts[pts.length - 1];
            cr.lineTo(right, py(last[1]));
            if (close) {
                cr.lineTo(right, bottom);
                cr.lineTo(px(pts[0][0]), bottom);
                cr.closePath();
            }
        };
        if (this._floor) {
            cr.setDash([3, 3], 0);
            cr.setLineWidth(1.5);
            cr.setSourceRGBA(0.9, 0.65, 0.04, 0.9);
            path(this._floor, false);
            cr.stroke();
            cr.setDash([], 0);
        }
        if (this._curve) {
            rgba(cr, accent, 0.18);
            path(this._curve, true);
            cr.fill();
            cr.setLineWidth(2);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            rgba(cr, accent);
            path(this._curve, false);
            cr.stroke();
            for (const [t, pwm] of this._curve) {
                cr.arc(px(t), py(pwm), 2.5, 0, 2 * Math.PI);
                cr.fill();
            }
        }
        if (this._temp !== null && this._temp !== undefined) {
            const x = Math.round(px(this._temp)) + 0.5;
            cr.setLineWidth(1);
            rgba(cr, text, 0.6);
            cr.moveTo(x, top - 4);
            cr.lineTo(x, bottom);
            cr.stroke();
            rgba(cr, text, 0.9);
            cr.arc(x, top - 4, 2.5, 0, 2 * Math.PI);
            cr.fill();
        }
        cr.$dispose();
    }
});

/** A strip showing the chosen lighting: colour, effect and brightness. */
const LightPreview = GObject.registerClass(
class LightPreview extends St.DrawingArea {
    _init() {
        super._init({style_class: 'z13-light-preview', x_expand: true});
        this._cfg = null;
        this.connect('repaint', () => this._draw());
    }

    set(cfg) {
        this._cfg = cfg;
        this.queue_repaint();
    }

    _draw() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const text = textColor(this);
        const r = Math.min(8, h / 2);
        cr.newSubPath();
        cr.arc(w - r, r, r, -Math.PI / 2, 0);
        cr.arc(w - r, h - r, r, 0, Math.PI / 2);
        cr.arc(r, h - r, r, Math.PI / 2, Math.PI);
        cr.arc(r, r, r, Math.PI, Math.PI * 1.5);
        cr.closePath();
        cr.clipPreserve();
        rgba(cr, text, 0.12);
        cr.fill();

        const c = this._cfg;
        const level = c ? [0, 0.4, 0.7, 1][c.brightness] ?? 1 : 0;
        if (!c || !c.on || level === 0) {
            cr.$dispose();
            return;
        }
        const hex = v => [0, 2, 4].map(i => parseInt(v.slice(i, i + 2), 16) / 255 * level);
        const [cr1, cg1, cb1] = hex(c.color || 'ffffff');
        const random = (c.color || '000000') === '000000';
        const pad = 3, y = pad, hh = h - 2 * pad;
        const strip = (x, width) => {
            cr.rectangle(x, y, width, hh);
            cr.fill();
        };
        if (c.mode === 'cycle' || c.mode === 'rainbow' || random) {
            const g = new Cairo.LinearGradient(pad, 0, w - pad, 0);
            const n = 7;
            for (let i = 0; i <= n; i++) {
                const hue = i / n;
                const k = j => { const t = (j + hue * 6) % 6; return Math.max(0, Math.min(1, Math.abs(t - 3) - 1)); };
                g.addColorStopRGB(i / n, k(0) * level, k(4) * level, k(2) * level);
            }
            cr.setSource(g);
            strip(pad, w - 2 * pad);
        } else if (c.mode === 'breathe') {
            const [cr2, cg2, cb2] = hex(c.color2 && c.color2 !== '000000' ? c.color2 : '000000');
            const g = new Cairo.LinearGradient(pad, 0, w - pad, 0);
            for (let i = 0; i <= 4; i++) {
                const even = i % 2 === 0;
                g.addColorStopRGB(i / 4, even ? cr1 : cr2, even ? cg1 : cg2, even ? cb1 : cb2);
            }
            cr.setSource(g);
            strip(pad, w - 2 * pad);
        } else {
            cr.setSourceRGB(cr1, cg1, cb1);
            strip(pad, w - 2 * pad);
            if (c.mode === 'strobe') {
                cr.setSourceRGBA(0, 0, 0, 0.55);
                for (let x = pad + 8; x < w - pad; x += 16)
                    strip(x, 8);
            }
        }
        // Key caps, so it reads as a keyboard.
        rgba(cr, text, 0.18);
        const key = 9, gap = 3;
        for (let x = pad + gap; x + key <= w - pad - gap; x += key + gap) {
            cr.rectangle(x, y + gap, key, hh - 2 * gap);
            cr.fill();
        }
        cr.$dispose();
    }
});

const tempLevel = t => (t === null || t === undefined ? 0 : t >= 90 ? 2 : t >= 75 ? 1 : 0);
const loadLevel = pct => (pct === null || pct === undefined ? 0 : pct >= 95 ? 1 : 0);

// ------------------------------------------------------------------ overview

// The Overview's tiles and cards are daemon state shared with the app and the
// Plasma widget (z13control/layout.py): the same keys, in the order the daemon
// gives. Each tile reads what the app's tile of the same key reads, put the way
// this menu's smaller tiles have room for: an icon, a short caption, a value, a
// gauge and one line of detail.
const DEFAULT_LAYOUT = ['temp', 'power', 'fans', 'battery', 'cpu', 'gpu', 'memory', 'gpu_mem', 'model_room', 'npu',
    'gpu_apps', 'sensors'];
const CARDS = {gpu_apps: 'Using the GPU', sensors: 'Other sensors'};

const tempText = v => (has(v) ? `${Math.round(v)}°` : '—');
const pctText = v => fmt(v, '%');

// A tile that belongs to a device names it after an '@': "gpu@pci-0000:03:00.0"
// is that GPU's load, "network@wlp195s0" one port. Without one it is the main
// GPU, the whole CPU, every port, every drive. scope: where telemetry lists the
// devices of that kind, by id.
const DEVICE_LISTS = {gpu: 'gpus', cpu: 'cpus', net: 'net', disk: 'disks'};
const MEM_BW_MAX = 256e9;   // bytes/s: LPDDR5X-8000 on 256 bits, the theoretical peak

/** ['gpu', 'pci-0000:03:00.0'] for 'gpu@pci-0000:03:00.0', ['gpu', null] for 'gpu'. */
function splitKey(key) {
    const at = key.indexOf('@');
    return at < 0 ? [key, null] : [key.slice(0, at), key.slice(at + 1) || null];
}

/** The device a keyed tile reads, or null when it is not there (an unplugged eGPU). */
const deviceOf = (t, scope, id) => (t?.[DEVICE_LISTS[scope]] ?? []).find(d => d.id === id) ?? null;

// The CPU's short label ("RYZEN AI MAX+ 395", "#2" added for a second package);
// the model name, cut before " w/ …", from a daemon that gives none.
const cpuName = d => d.label || (d.name ?? '').replace(/\s+w\/.*$/, '');

/** What a device is called in a caption: the user's name for a GPU, else its own. */
function deviceLabel(scope, id, d, s) {
    if (scope === 'gpu')
        return d?.label || s?.names?.gpus?.[id] || d?.name || id;
    if (scope === 'cpu')
        return (d && cpuName(d)) || id;
    return d?.label || id;
}

const severalGpus = t => (t.gpus?.length ?? 0) > 1;

/** One GPU's readings: a keyed tile's own GPU, or the main one's from the flat fields. */
function gpuOf(t, d) {
    if (d)
        return d;
    return {...(t.gpus?.[0] ?? {}), primary: true, busy: t.gpu_busy, mhz: t.gpu_mhz, temp: t.gpu_temp,
        power: t.gpu_power, mem_used: t.gpu_mem_used, mem_total: t.gpu_mem_total, vram_used: t.vram_used,
        vram_total: t.vram_total, gtt_used: t.gtt_used, gtt_total: t.gtt_total, mclk_mhz: t.mclk_mhz,
        vcn_busy: t.vcn_busy};
}

/** One CPU package's readings, or the whole CPU's. */
const cpuOf = (t, d) => d ?? {percent: t.cpu_percent, mhz: t.cpu_mhz, threads: GLib.get_num_processors(),
    cores: t.cpu_cores};

// Two directions in a half-width tile: their sum as the value, each in the detail.
const total = (a, b) => (has(a) || has(b) ? rateText((a ?? 0) + (b ?? 0)) : '—');
const flow = (down, up) => (has(down) || has(up) ? `↓ ${rateText(down)} ↑ ${rateText(up)}` : '');

/** Charging, as the battery reports it ("Charging", not "Not charging" or "Discharging"). */
const charging = status => /charging/i.test(status ?? '') && !/not|dis/i.test(status ?? '');

// kind -> {icon, caption, scope (the device kind a key may name), strip (a bar per core),
//          read(telemetry, state, device or null) -> [value, fraction or null, level, detail, cores]}
const TILE_KINDS = {
    temp: {icon: 'power-profile-performance-symbolic', caption: 'CPU temp', read: (t, s) => {
        const a = s.alerts ?? {};
        return [tempText(t.apu_temp), ratio(t.apu_temp ?? 0, TEMP_MAX), tempLevel(t.apu_temp),
            joined(has(t.gpu_temp) ? `GPU ${tempText(t.gpu_temp)}` : '', a.enabled ? `alert at ${a.temp ?? 95}°` : '')];
    }},
    power: {icon: 'system-shutdown-symbolic', caption: 'APU power', read: (t, s) =>
        [fmt(t.apu_power, ' W', 1), ratio(t.apu_power ?? 0, s.tdp?.abs_max ?? POWER_MAX), 0,
            t.profile ? `Profile: ${s.stock_profiles?.includes(t.profile) ? title(t.profile) : t.profile}` : ''],
    },
    // Both fans, the faster one as the value; what drives them in the detail.
    fans: {icon: fanIcon, caption: 'Fans', read: t => {
        const rpm = (t.fan_rpm ?? []).filter(has);
        if (!rpm.length)
            return ['—', 0, 0, 'No fan reported'];
        const top = Math.max(...rpm);
        return [`${top} RPM`, top / FAN_MAX_RPM, 0,
            joined(rpm.length > 1 ? `${rpm.join(' / ')} RPM` : '', t.fan_mode ? title(t.fan_mode) : '')];
    }},
    battery: {icon: 'battery-good-symbolic', caption: 'Battery', read: t => {
        const pct = t.battery_pct;
        if (!has(pct))
            return ['—', 0, 0, 'No battery reported'];
        const power = has(t.battery_power) && t.battery_power > 0 ? fmt(t.battery_power, ' W', 1) : '';
        return [fmt(pct, '%'), pct / 100, pct <= 15 && !charging(t.battery_status) ? 2 : 0,
            joined(t.battery_status ?? (t.on_ac ? 'Plugged in' : 'On battery'), power)];
    }},
    // The firmware's own package sensor, beside the die temperature above.
    package_temp: {icon: 'power-profile-performance-symbolic', caption: 'Package temp', read: t =>
        [tempText(t.package_temp), ratio(t.package_temp ?? 0, TEMP_MAX), tempLevel(t.package_temp),
            has(t.package_temp) ? 'Firmware sensor' : 'Not reported'],
    },
    cpu: {icon: cpuIcon, caption: 'CPU', scope: 'cpu', read: (t, s, d) => {
        const c = cpuOf(t, d);
        return [pctText(c.percent), ratio(c.percent ?? 0, 100), loadLevel(c.percent),
            joined(c.threads ? `${c.threads} threads` : '', c.mhz ? mhzText(c.mhz) : '')];
    }},
    cpu_clock: {icon: cpuIcon, caption: 'CPU clock', scope: 'cpu', read: (t, s, d) => {
        const mhz = cpuOf(t, d).mhz;
        const max = s.cpu?.bounds?.max;
        const boost = t.cpu_boost === true ? 'boost on' : t.cpu_boost === false ? 'boost off' : '';
        return [mhzText(mhz), mhz && max ? mhz * 1000 / max : null, 0,
            joined(EPP_TITLES[t.cpu_epp] ?? t.cpu_epp ?? '', boost) || 'Fastest core'];
    }},
    // The fastest core's clock over a bar per core, as tall as that core is busy.
    cpu_cores: {icon: cpuIcon, caption: 'CPU cores', scope: 'cpu', strip: true, read: (t, s, d) => {
        const cores = cpuOf(t, d).cores ?? [];
        const busy = cores.map(c => c.busy).filter(has);
        return [mhzText(Math.max(0, ...cores.map(c => c.mhz ?? 0))), null, 0,
            cores.length ? joined(`${cores.length} cores`, busy.length ? `busiest ${Math.round(Math.max(...busy))}%` : '') : '',
            cores.map(c => c.busy)];
    }},
    // RAPL reads only as root; the package figure includes the cores.
    cpu_power: {icon: cpuIcon, caption: 'CPU power', read: t => {
        const pkg = has(t.package_power) ? `package ${fmt(t.package_power, ' W', 1)}` : '';
        if (!has(t.cpu_power))
            return ['—', null, 0, pkg || 'Needs the service as root'];
        return [fmt(t.cpu_power, ' W', 1), ratio(t.cpu_power, POWER_MAX), 0, pkg];
    }},
    gpu: {icon: 'video-display-symbolic', caption: 'GPU', scope: 'gpu', read: (t, s, d) => {
        const g = gpuOf(t, d);
        return [pctText(g.busy), ratio(g.busy ?? 0, 100), loadLevel(g.busy),
            joined(!d && severalGpus(t) ? g.label : '', g.mhz ? mhzText(g.mhz) : '',
                has(g.temp) ? tempText(g.temp) : '') || (g.label ?? '')];
    }},
    gpu_clock: {icon: 'video-display-symbolic', caption: 'GPU clock', scope: 'gpu', read: (t, s, d) => {
        const g = gpuOf(t, d);
        // The clock policy and its range are the APU's own GPU's.
        const clocks = g.primary ? s.gpu?.clocks ?? [] : [];
        const level = g.primary ? GPU_TITLES[t.gpu_level] ?? t.gpu_level : null;
        return [mhzText(g.mhz), g.mhz && clocks.length ? g.mhz / Math.max(...clocks) : null, 0,
            joined(level ? `${level} policy` : '', g.mclk_mhz ? `memory ${mhzText(g.mclk_mhz)}` : '')];
    }},
    gpu_temp: {icon: 'video-display-symbolic', caption: 'GPU temp', scope: 'gpu', read: (t, s, d) => {
        const g = gpuOf(t, d);
        return [tempText(g.temp), ratio(g.temp ?? 0, TEMP_MAX), tempLevel(g.temp),
            joined(!d && severalGpus(t) ? g.label : '', g.vendor === 'nvidia' ? '' : 'Edge sensor')];
    }},
    memory: {icon: 'drive-harddisk-solidstate-symbolic', caption: 'Memory', read: t => {
        const f = ratio(t.ram_used, t.ram_total);
        const swap = t.swap_used ?? 0;
        return [has(t.ram_used) ? size(t.ram_used) : '—', f ?? 0, f > 0.9 ? 1 : 0,
            f === null ? '' : joined(`of ${size(t.ram_total)} · ${Math.round(f * 100)}%`,
                swap > 0.05 * 1024 ** 3 ? `swap ${size(swap)}` : '')];
    }},
    // The APU's GPU has a small dedicated carve-out (VRAM) and borrows the rest
    // from system memory (GTT): together, what it can use. A card has its VRAM.
    gpu_mem: {icon: scienceIcon, caption: 'GPU memory', scope: 'gpu', read: (t, s, d) => {
        const g = gpuOf(t, d);
        const f = ratio(g.mem_used, g.mem_total);
        return [size(g.mem_used), f ?? 0, f > 0.9 ? 1 : 0,
            g.mem_used && has(g.gtt_used) ? `VRAM ${size(g.vram_used)} + ${size(g.gtt_used)} shared`
                : g.mem_total ? `of ${size(g.mem_total)}` : ''];
    }},
    // What a model can still load into: the daemon bounds the shared part by the
    // RAM the rest of the system leaves free.
    model_room: {icon: scienceIcon, caption: 'For models', read: t =>
        [size(t.gpu_mem_free), ratio(t.gpu_mem_free, t.gpu_mem_total) ?? 0,
            has(t.gpu_mem_free) && t.gpu_mem_free < 4 * 1024 ** 3 ? 1 : 0,
            t.gpu_mem_total ? `free of ${size(t.gpu_mem_total)}` : ''],
    },
    // No amber when the carve-out fills: that is normal, the driver then spills into GTT.
    vram: {icon: 'video-display-symbolic', caption: 'VRAM', scope: 'gpu', read: (t, s, d) => {
        const g = gpuOf(t, d);
        return [size(g.vram_used), ratio(g.vram_used, g.vram_total) ?? 0, 0,
            g.vram_total ? `of ${size(g.vram_total)} dedicated` : ''];
    }},
    gtt: {icon: ramIcon, caption: 'Shared', scope: 'gpu', read: (t, s, d) => {
        const g = gpuOf(t, d);
        return [size(g.gtt_used), ratio(g.gtt_used, g.gtt_total) ?? 0, 0,
            g.gtt_total ? `of ${size(g.gtt_total)} from RAM` : ''];
    }},
    mclk: {icon: ramIcon, caption: 'Memory clock', read: t =>
        [mhzText(t.mclk_mhz), null, 0, t.fclk_mhz ? `fabric ${mhzText(t.fclk_mhz)}` : 'Memory and fabric'],
    },
    // The NPU reads only through the system daemon running as root.
    npu: {icon: npuIcon, caption: 'NPU', read: t => {
        if (has(t.npu_power)) {
            return [fmt(t.npu_power, ' W', 2), ratio(t.npu_busy ?? 0, 100), 0,
                joined(`${Math.round(t.npu_busy ?? 0)}% busy`, t.npu_mhz ? mhzText(t.npu_mhz) : '')];
        }
        if (has(t.npu_mhz)) // this firmware reports its clock but no power or load
            return [mhzText(t.npu_mhz), null, 0, 'No load reported'];
        return ['—', 0, 0, 'Needs the service as root'];
    }},
    gpu_power: {icon: 'video-display-symbolic', caption: 'GPU power', scope: 'gpu', read: (t, s, d) => {
        const g = gpuOf(t, d);
        return [fmt(g.power, ' W', 1), g.primary ? ratio(g.power ?? 0, POWER_MAX) : null, 0,
            g.primary && has(t.apu_power) ? `of ${fmt(t.apu_power, ' W', 1)} APU power` : ''];
    }},
    // What holds the chip below its clocks: heat, a power limit, current.
    throttle: {icon: speedIcon, caption: 'Throttling', read: t => {
        if (!Array.isArray(t.throttle))
            return ['—', null, 0, ''];
        return t.throttle.length ? ['Held back', null, 1, t.throttle.join(' · ')]
            : ['None', null, 0, 'Nothing holds it back'];
    }},
    mem_bw: {icon: ramIcon, caption: 'Memory bandwidth', read: t => {
        if (!has(t.dram_read) && !has(t.dram_write))
            return ['—', null, 0, ''];
        const total = (t.dram_read ?? 0) + (t.dram_write ?? 0);
        return [`${(total / 1e9).toFixed(1)} GB/s`, total / MEM_BW_MAX, 0,
            `read ${rateText(t.dram_read)} · write ${rateText(t.dram_write)}`];
    }},
    network: {icon: netIcon, caption: 'Network', scope: 'net', read: (t, s, d) => {
        const [rx, tx] = d ? [d.rx, d.tx] : [t.net_rx, t.net_tx];
        const ports = d ? d.label ?? d.id : (t.net ?? []).map(n => n.label ?? n.id).join(' · ') || 'No port up';
        return [total(rx, tx), null, 0, joined(flow(rx, tx), ports)];
    }},
    disk: {icon: diskIcon, caption: 'Disk', scope: 'disk', read: (t, s, d) => {
        const [r, w] = d ? [d.read, d.write] : [t.disk_read, t.disk_write];
        const drives = d ? d.label ?? d.id : (t.disks ?? []).map(x => x.label ?? x.id).join(' · ');
        return [total(r, w), null, 0, joined(has(r) || has(w) ? `read ${rateText(r)} · write ${rateText(w)}` : '', drives)];
    }},
    video: {icon: videoIcon, caption: 'Video engine', scope: 'gpu', read: (t, s, d) => {
        const busy = gpuOf(t, d).vcn_busy;
        return [pctText(busy), ratio(busy ?? 0, 100), loadLevel(busy), 'encode and decode'];
    }},
    // Pressure stall: the share of the last 10 s that work waited for a CPU, memory or I/O.
    pressure: {icon: waitIcon, caption: 'Pressure', read: t => {
        const p = t.psi ?? {cpu: t.psi_cpu, memory: t.psi_memory, io: t.psi_io};
        const all = [p.cpu, p.memory, p.io].filter(has);
        if (!all.length)
            return ['—', null, 0, ''];
        const top = Math.max(...all);
        return [pctText(top), top / 100, top >= 25 ? 1 : 0,
            `CPU ${pctText(p.cpu)} · memory ${pctText(p.memory)} · I/O ${pctText(p.io)}`];
    }},
};

/** What a key's tile reads; a keyed device that is gone says so. */
function readTile(key, t, s) {
    const [kind, id] = splitKey(key);
    const spec = TILE_KINDS[kind];
    if (!id)
        return spec.read(t, s, null);
    const d = deviceOf(t, spec.scope, id);
    return d ? spec.read(t, s, d) : ['—', null, 0, 'Not connected'];
}

/** The caption: the user's own for this key, else the short title, and the device for a keyed tile. */
function tileCaption(key, t, s) {
    const own = s?.names?.tiles?.[key];
    if (own)
        return own;
    const [kind, id] = splitKey(key);
    const spec = TILE_KINDS[kind];
    if (!id)
        return spec.caption;
    return `${spec.caption} · ${deviceLabel(spec.scope, id, t ? deviceOf(t, spec.scope, id) : null, s)}`;
}

/** A key this menu can draw: a known kind, and a device only where the kind has them. */
function drawable(key) {
    const [kind, id] = splitKey(key);
    return Object.hasOwn(TILE_KINDS, kind) && (!id || Boolean(TILE_KINDS[kind].scope));
}

/** An NPU once the daemon reports one, even before it has readings. */
const npuPresent = (s, t) => Boolean(s?.npu_available || has(t?.npu_busy) || has(t?.npu_power) || has(t?.npu_mhz));

// ---------------------------------------------------------------- indicator

const Z13Indicator = GObject.registerClass(
class Z13Indicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.5, 'Z13 Control');
        this._ext = extension;
        this._state = null;
        this._online = false;
        this._syncing = false;
        this._pollId = 0;
        this._refreshPending = false;
        this._lastTelemetry = null;
        this._tileKeys = null;
        this._tiles = new Map();
        // The GPU memory card is read only while the menu is open and shows it.
        this._gpuAppsId = 0;
        this._gpuAppsCancellable = null;
        // Cancelled on destroy, so a reply still on its way never reaches widgets that are gone.
        this._cancellable = new Gio.Cancellable();

        const box = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        this._icon = new St.Icon({icon_name: PROFILE_ICONS.balanced, style_class: 'system-status-icon'});
        this._panelLabel = new St.Label({text: '', y_align: Clutter.ActorAlign.CENTER, style_class: 'z13-panel-label'});
        box.add_child(this._icon);
        box.add_child(this._panelLabel);
        this.add_child(box);

        this._buildMenu();

        this._bus = DAEMON_ON_SESSION ? Gio.DBus.session : Gio.DBus.system;
        this._signalId = this._bus.signal_subscribe(BUS_NAME, INTERFACE, 'StateChanged', OBJECT_PATH, null,
            Gio.DBusSignalFlags.NONE, () => this._refresh());
        // AUTO_START: if the daemon is not running yet (early login), starting the
        // watch activates it rather than sitting on the warning icon.
        this._watchId = Gio.bus_watch_name(DAEMON_ON_SESSION ? Gio.BusType.SESSION : Gio.BusType.SYSTEM,
            BUS_NAME, Gio.BusNameWatcherFlags.AUTO_START,
            () => this._setOnline(true), () => this._setOnline(false));

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this._refresh();
                this._fitReadout();
            }
            this._schedulePoll();
            this._syncGpuApps();
        });
    }

    // Cap the scrolling readout at what the monitor leaves once everything else in
    // the menu has its room. St lengths are in logical pixels, the work area in
    // physical ones.
    _fitReadout() {
        if (!this._readout)
            return;
        const monitor = Main.layoutManager.findIndexForActor(this) ?? Main.layoutManager.primaryIndex;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
        this._readout.style = null;
        const [, menuH] = this.menu.box.get_preferred_height(-1);
        const [, readoutH] = this._readout.get_preferred_height(-1);
        const room = area.height - (menuH - readoutH) - 48 * scale;
        this._readout.style = `max-height: ${Math.max(160 * scale, room) / scale}px;`;
    }

    // ------------------------------------------------------------ menu

    _buildMenu() {
        const m = this.menu;

        m.box.add_style_class_name('z13-menu');

        // Live readout: three temperature dials, then the Overview's tiles and
        // cards in the order the daemon keeps for every front-end.
        this._statsItem = new PopupMenu.PopupBaseMenuItem({activate: false, can_focus: false});
        this._statsItem.track_hover = false;
        const stats = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'z13-stats', x_expand: true});

        const hero = new St.BoxLayout({style_class: 'z13-hero', x_expand: true});
        // Three dials: the CPU die, the firmware's package sensor, the GPU.
        this._rings = {};
        for (const [key, caption] of [['cpu', 'CPU'], ['apu', 'APU'], ['gpu', 'GPU']]) {
            const r = new Ring();
            r.caption.text = caption;
            r.add_style_class_name('z13-ring-small');
            hero.add_child(r);
            this._rings[key] = r;
        }
        this._ring = this._rings.cpu;
        const heroText = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'z13-hero-text',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._statsTitle = new St.Label({text: 'Z13 Control', style_class: 'z13-stats-title'});
        const pillRow = new St.BoxLayout({style_class: 'z13-pill-row'});
        this._profilePill = new St.BoxLayout({style_class: 'z13-pill'});
        this._profilePillIcon = new St.Icon({icon_name: PROFILE_ICONS.balanced, style_class: 'z13-pill-icon',
            y_align: Clutter.ActorAlign.CENTER});
        this._profilePillLabel = new St.Label({style_class: 'z13-pill-label', y_align: Clutter.ActorAlign.CENTER});
        this._profilePill.add_child(this._profilePillIcon);
        this._profilePill.add_child(this._profilePillLabel);
        pillRow.add_child(this._profilePill);
        this._statsPower = new St.Label({style_class: 'z13-stats-line'});
        for (const w of [this._statsTitle, pillRow, this._statsPower])
            heroText.add_child(w);
        hero.add_child(heroText);
        stats.add_child(hero);

        // Filled from the layout by _syncLayout. With every tile and both cards the
        // readout is taller than any screen, so it scrolls; _fitReadout keeps the
        // profile buttons, the submenus and the footer on screen.
        const readout = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this._tileGrid = grid([], 2, 'z13-tiles');
        readout.add_child(this._tileGrid);
        this._cardBox = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'z13-overview-cards',
            x_expand: true});
        this._cards = {gpu_apps: new GpuAppsCard(), sensors: new SensorsCard()};
        for (const card of Object.values(this._cards)) {
            card.visible = false;
            this._cardBox.add_child(card);
        }
        readout.add_child(this._cardBox);
        this._readout = new St.ScrollView({hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true, x_expand: true});
        this._readout.set_child(readout);
        stats.add_child(this._readout);
        this._statsItem.add_child(stats);
        m.addMenuItem(this._statsItem);

        this._offlineItem = new PopupMenu.PopupMenuItem('Daemon not running', {reactive: false});
        m.addMenuItem(this._offlineItem);

        this._controls = new PopupMenu.PopupMenuSection();
        m.addMenuItem(this._controls);
        const c = this._controls;

        // Profiles.
        this._profilePicker = new IconPicker(name => this._call('SetProfile', '(s)', [name]));
        c.addMenuItem(this._profilePicker);

        c.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._buildPower(c);
        this._buildCpu(c);
        this._buildGpu(c);
        this._buildFans(c);
        this._buildLighting(c);
        this._buildBattery(c);
        this._buildTouchpad(c);
        this._buildSleep(c);
        this._buildAutoswitch(c);
        this._buildSystem(c);

        m.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        // Footer: choose the tiles, open the app, quit its background process, hide this menu.
        const footer = new St.BoxLayout({style_class: 'z13-footer', x_expand: true});
        footer.add_child(new St.Label({text: 'Z13 Control', style_class: 'z13-footer-title',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        const iconButton = (icon, name, onClick) => {
            const b = new St.Button({style_class: 'z13-footer-button', can_focus: true,
                child: new St.Icon({icon_name: icon, style_class: 'z13-footer-icon'})});
            b.accessible_name = name;
            b.connect('clicked', onClick);
            footer.add_child(b);
            return b;
        };
        iconButton('view-grid-symbolic', 'Customize…', () => this._customize());
        iconButton('window-new-symbolic', 'Open Z13 Control', () => this._openApp());
        // Quits the background app that listens for the Armoury Crate key. The
        // daemon keeps running; this menu keeps working. Kept visible but
        // insensitive when nothing is running, so it never disappears on you.
        this._quitButton = iconButton('application-exit-symbolic', 'Quit Z13 Control', () => this._quitApp());
        this._quitButton.reactive = false;
        this._quitButton.add_style_class_name('insensitive');
        this._appWatchId = Gio.bus_watch_name(Gio.BusType.SESSION, APP_NAME, Gio.BusNameWatcherFlags.NONE,
            () => this._setQuitEnabled(true), () => this._setQuitEnabled(false));
        iconButton('view-conceal-symbolic', 'Hide this menu', () => this._hideMenu());
        m.addMenuItem(plain(footer));
    }

    _setQuitEnabled(on) {
        this._quitButton.reactive = on;
        this._quitButton.can_focus = on;
        if (on)
            this._quitButton.remove_style_class_name('insensitive');
        else
            this._quitButton.add_style_class_name('insensitive');
    }

    // org.gnome.Shell is served by GNOME Shell's own process, the one running
    // this code. A *synchronous* call from here would block the compositor
    // waiting for a reply that only it can send, freezing the desktop until the
    // call times out. Every call from this extension is asynchronous.
    _hideMenu() {
        // Turning the extension off is the only way to remove a top-bar item;
        // Z13 Control → System → Desktop brings it back.
        Gio.DBus.session.call('org.gnome.Shell', '/org/gnome/Shell', 'org.gnome.Shell.Extensions',
            'DisableExtension', new GLib.Variant('(s)', [this._ext.uuid]), null,
            Gio.DBusCallFlags.NONE, 3000, null, (bus, res) => {
                try {
                    bus.call_finish(res);
                    Main.notify('Z13 Control', 'Top-bar menu hidden. Turn it back on in Z13 Control → System.');
                } catch (e) {
                    Main.notifyError('Z13 Control', `Could not hide the menu: ${e.message ?? e}`);
                }
            });
    }

    _quitApp() {
        Gio.DBus.session.call(APP_NAME, APP_PATH, 'org.freedesktop.Application', 'ActivateAction',
            new GLib.Variant('(sava{sv})', ['quit', [], {}]), null,
            Gio.DBusCallFlags.NO_AUTO_START, 3000, null, (bus, res) => {
                try {
                    bus.call_finish(res);
                } catch (e) {
                    Main.notifyError('Z13 Control', `Could not quit the app: ${e.message ?? e}`);
                }
            });
    }

    _buildPower(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('Power limits', true);
        sub.icon.icon_name = 'power-profile-performance-symbolic';
        this._powerSub = sub;
        const menu = sub.menu;

        this._tdpMode = heading('');
        menu.addMenuItem(this._tdpMode);
        this._tdpPresets = new IconPicker(name => {
            if (name === 'auto')
                this._call('ResetTdp', '(s)', ['']);
            else
                this._applyTdpPreset(name);
        }, {perRow: 5});
        this._tdpPresets.setChoices([...TDP_PRESETS.map(([n, , icon]) => [n, n, icon]),
            ['auto', 'Firmware', 'emblem-system-symbolic']]);
        menu.addMenuItem(this._tdpPresets);

        this._tdpSliders = ['Sustained (PL1)', 'Short boost (PL2)', 'Fast boost (PL3)'].map((label, i) => {
            const s = new SliderItem(label, 5, 93, 1, v => `${v} W`, () => this._commitTdp());
            s.onChange = () => this._orderTdp(i);
            menu.addMenuItem(s);
            return s;
        });
        this._tdpWarning = new PopupMenu.PopupMenuItem('', {reactive: false, can_focus: false});
        this._tdpWarning.label.add_style_class_name('z13-warning');
        menu.addMenuItem(this._tdpWarning);
        parent.addMenuItem(sub);
    }

    _buildCpu(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('CPU', true);
        sub.icon.icon_name = 'power-profile-balanced-symbolic';
        this._cpuSub = sub;
        this._cpuStatus = heading('');
        sub.menu.addMenuItem(this._cpuStatus);
        this._eppPicker = new IconPicker(name => this._setCpu({epp: name}), {perRow: 5});
        sub.menu.addMenuItem(this._eppPicker);
        // Turning boost off is what actually cools a single core pinned at its
        // temperature ceiling; no fan curve reaches that.
        this._boostSwitch = new PopupMenu.PopupSwitchMenuItem('Turbo boost', true);
        this._boostSwitch.connect('toggled', (_i, on) => {
            if (!this._syncing)
                this._setCpu({boost: on ? 1 : 0});
        });
        sub.menu.addMenuItem(this._boostSwitch);
        // The clock range, in MHz; the sliders push each other so min ≤ max.
        const mhz = v => `${Math.round(v)} MHz`;
        this._freqSliders = ['Minimum clock', 'Maximum clock'].map((label, i) => {
            const s = new SliderItem(label, 400, 5200, CPU_STEP_MHZ, mhz, () => this._commitFreq(i));
            s.onChange = () => this._orderFreq(i);
            sub.menu.addMenuItem(s);
            return s;
        });
        sub.menu.addAction('Leave it to the firmware', () => this._call('ResetCpu', '(s)', ['']));
        parent.addMenuItem(sub);
    }

    // SetCpuRange writes every setting at once, so whatever this call is not changing
    // has to be carried over from the profile's own overrides.
    _setCpu({epp, min, max, boost}) {
        const cur = this._activeProfile()?.cpu ?? {};
        const keptBoost = cur.boost === null || cur.boost === undefined ? -1 : (cur.boost ? 1 : 0);
        this._call('SetCpuRange', '(ssiii)', ['',
            epp !== undefined ? epp : (cur.epp || ''),
            min !== undefined ? min : (cur.min_freq_khz || 0),
            max !== undefined ? max : (cur.max_freq_khz || 0),
            boost !== undefined ? boost : keptBoost]);
    }

    /** Keep min ≤ max while the user drags slider i. */
    _orderFreq(i) {
        const [lo, hi] = this._freqSliders;
        if (lo.value > hi.value)
            this._freqSliders[1 - i].setValue(this._freqSliders[i].value);
    }

    _commitFreq(i) {
        // The slider moved, and the other one too where this one crossed it.
        const keys = ['min', 'max'];
        const value = Math.round(this._freqSliders[i].value * 1000);
        const change = {[keys[i]]: value};
        const otherLive = this._state?.cpu?.current?.[`${keys[1 - i]}_freq_khz`];
        if (has(otherLive) && (i === 0 ? otherLive < value : otherLive > value))
            change[keys[1 - i]] = value;
        this._setCpu(change);
    }

    // The GPU's clock policy, part of the active profile like the CPU's settings.
    _buildGpu(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('GPU', true);
        sub.icon.icon_name = 'video-display-symbolic';
        this._gpuSub = sub;
        this._gpuStatus = heading('');
        sub.menu.addMenuItem(this._gpuStatus);
        this._gpuPicker = new IconPicker(level => this._call('SetGpu', '(ss)', ['', level]));
        sub.menu.addMenuItem(this._gpuPicker);
        this._gpuReset = sub.menu.addAction("Back to the profile's default", () => this._call('SetGpu', '(ss)', ['', '']));
        parent.addMenuItem(sub);
    }

    _buildFans(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('Fans', true);
        sub.icon.gicon = fanIcon();
        this._fansSub = sub;
        this._fanStatus = heading('');
        sub.menu.addMenuItem(this._fanStatus);
        this._fanCurve = new FanCurveArea();
        sub.menu.addMenuItem(plain(this._fanCurve));
        // Picking the current profile's own choice changes nothing; another one
        // switches the power profile with it, so power and fans stay matched.
        this._fanPicker = new IconPicker(name => this._call('SetFanPreset', '(s)', [name]));
        this._fanPicker.setChoices(FAN_CHOICES);
        sub.menu.addMenuItem(this._fanPicker);
        sub.menu.addAction('Edit curve…', () => this._openApp('fans'));
        parent.addMenuItem(sub);
    }

    _buildLighting(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('Lighting', true);
        sub.icon.icon_name = 'keyboard-brightness-symbolic';
        this._lightSub = sub;
        const menu = sub.menu;

        this._lightPreview = new LightPreview();
        menu.addMenuItem(plain(this._lightPreview));

        this._zonePicker = new IconPicker((zone, on) => this._call('SetZoneEnabled', '(sb)', [zone, on]), {toggle: true});
        menu.addMenuItem(this._zonePicker);

        this._brightness = new SliderItem('Brightness', 0, 3, 1, v => BRIGHTNESS[v], v => this._call('SetBrightness', '(i)', [v]));
        menu.addMenuItem(this._brightness);

        menu.addMenuItem(heading('Effect'));
        this._modes = new ChipsItem(mode => this._setLighting({mode}));
        this._modes.setChoices(MODES.map(x => [x, title(x)]));
        menu.addMenuItem(this._modes);

        menu.addMenuItem(heading('Color'));
        this._swatches = new SwatchesItem(color => this._setLighting({color}));
        menu.addMenuItem(this._swatches);

        menu.addMenuItem(heading('Speed'));
        this._speeds = new ChipsItem(speed => this._setLighting({speed}));
        this._speeds.setChoices(SPEEDS.map(x => [x, title(x)]));
        menu.addMenuItem(this._speeds);

        // Each zone switches itself off on its own conditions.
        this._autoLight = new Map();
        this._autoHeadings = new Map();
        for (const zone of ['keyboard', 'lightbar']) {
            const h = heading(`${title(zone)} off automatically`);
            menu.addMenuItem(h);
            this._autoHeadings.set(zone, h);
            for (const [key, label] of [['off_on_battery', 'On battery'],
                ['idle_minutes', 'When idle for 10 minutes'],
                ['off_when_detached', 'While the keyboard is detached']]) {
                const sw = new PopupMenu.PopupSwitchMenuItem(label, false);
                sw.connect('toggled', (_i, on) => {
                    if (this._syncing)
                        return;
                    const a = this._state?.lighting_auto?.[zone] ?? {};
                    const next = {
                        off_on_battery: a.off_on_battery ?? false,
                        idle_minutes: a.idle_minutes ?? 0,
                        off_when_detached: a.off_when_detached ?? false,
                    };
                    next[key] = key === 'idle_minutes' ? (on ? 10 : 0) : on;
                    this._call('SetLightingAuto', '(sbib)',
                        [zone, next.off_on_battery, next.idle_minutes, next.off_when_detached]);
                });
                menu.addMenuItem(sw);
                this._autoLight.set(`${zone}:${key}`, sw);
            }
        }
        parent.addMenuItem(sub);
    }

    _buildBattery(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('Battery', true);
        sub.icon.icon_name = 'battery-good-charging-symbolic';
        this._batterySub = sub;
        // Charge gauge with the limit marked on it.
        this._batteryTile = new Tile('battery-good-symbolic', 'Charge', {barClass: 'tall'});
        sub.menu.addMenuItem(plain(this._batteryTile));
        this._chargePicker = new IconPicker(pct => this._call('SetBatteryLimit', '(i)', [pct]));
        this._chargePicker.setChoices(CHARGE_PRESETS.map(p => [p, `${p}%`, `battery-level-${p}-symbolic`]));
        sub.menu.addMenuItem(this._chargePicker);
        this._charge = new SliderItem('Charge limit', 20, 100, 5, v => `${v}%`, v => this._call('SetBatteryLimit', '(i)', [v]));
        sub.menu.addMenuItem(this._charge);
        parent.addMenuItem(sub);
    }

    // The keyboard folio's touchpad, at the top level: it is switched far more
    // often than anything left in System.
    _buildTouchpad(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('Touchpad', true);
        sub.icon.icon_name = 'input-touchpad-symbolic';
        this._touchpadSub = sub;
        this._tabletItems ??= new Map();
        sub.menu.addMenuItem(this._tabletSwitch('folio_touchpad', 'Keyboard touchpad'));
        const mouse = new PopupMenu.PopupSwitchMenuItem('Off while a mouse is connected', false);
        mouse.connect('toggled', (_i, on) => {
            if (!this._syncing)
                this._call('SetTouchpadWithMouse', '(b)', [Boolean(on)]);
        });
        sub.menu.addMenuItem(mouse);
        this._tabletItems.set('touchpad_off_with_mouse', mouse);
        parent.addMenuItem(sub);
    }

    _buildSleep(parent) {
        this._sleep = new SleepSettings();
        if (!this._sleep.available)
            return;
        const sub = new PopupMenu.PopupSubMenuMenuItem('Sleep', true);
        sub.icon.icon_name = 'weather-clear-night-symbolic';
        this._sleepSub = sub;
        this._keepAwake = new PopupMenu.PopupSwitchMenuItem('Keep awake', false);
        this._keepAwake.connect('toggled', (_i, on) => {
            if (!this._sleepSyncing)
                this._sleep.setKeepAwake(on);
        });
        sub.menu.addMenuItem(this._keepAwake);
        sub.menu.addMenuItem(heading('Blank screen'));
        this._blankChips = new ChipsItem(v => this._sleep.setBlank(v));
        sub.menu.addMenuItem(this._blankChips);
        this._sleepChips = {};
        for (const [source, text] of [['ac', 'Sleep when plugged in'], ['battery', 'Sleep on battery']]) {
            sub.menu.addMenuItem(heading(text));
            const chips = new ChipsItem(v => this._sleep.setSleepAfter(source, v));
            sub.menu.addMenuItem(chips);
            this._sleepChips[source] = chips;
        }
        parent.addMenuItem(sub);
        // GNOME Settings, the app and this menu all write the same settings; any
        // of them changing redraws this.
        this._sleep.connect(() => this._renderSleep());
        this._renderSleep();
    }

    _renderSleep() {
        if (!this._sleepSub)
            return;
        this._sleepSyncing = true;
        try {
            const awake = this._sleep.keepAwake();
            this._keepAwake.setToggleState(awake);
            const fill = (chips, base, current) => {
                chips.setChoices(sleepChoices(base, current).map(v => [v, sleepLabel(v, true)]));
                chips.setActive(current);
            };
            fill(this._blankChips, BLANK_CHOICES, this._sleep.blank());
            for (const source of SLEEP_SOURCES)
                fill(this._sleepChips[source], SLEEP_CHOICES[source], this._sleep.sleepAfter(source));
            // The row says what happens on the power source in use now.
            const now = this._sleep.sleepAfter(this._lastTelemetry?.on_ac === false ? 'battery' : 'ac');
            this._setStatus(this._sleepSub, awake ? 'Kept awake' : now ? `After ${sleepLabel(now)}` : 'Never');
        } finally {
            this._sleepSyncing = false;
        }
    }

    // One of the two settings SetTablet carries; the other is sent as it stands.
    _tabletSwitch(key, label) {
        const sw = new PopupMenu.PopupSwitchMenuItem(label, false);
        sw.connect('toggled', (_i, on) => {
            if (this._syncing)
                return;
            const t = {...this._state?.tablet, [key]: on};
            this._call('SetTablet', '(bb)', [Boolean(t.virtual_switch), t.folio_touchpad !== false]);
        });
        this._tabletItems.set(key, sw);
        return sw;
    }

    _buildAutoswitch(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('Auto-switch', true);
        sub.icon.icon_name = 'ac-adapter-symbolic';
        this._autoSub = sub;
        this._autoSwitch = new PopupMenu.PopupSwitchMenuItem('Switch profile on plug / unplug', false);
        this._autoSwitch.connect('toggled', (_i, on) => {
            if (!this._syncing)
                this._setAutoswitch({enabled: on});
        });
        sub.menu.addMenuItem(this._autoSwitch);

        // Two cards, one per power source, each with the profile to use.
        const card = (icon, label, chips) => {
            const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'z13-tile z13-card', x_expand: true});
            const row = new St.BoxLayout({style_class: 'z13-tile-row'});
            row.add_child(new St.Icon({icon_name: icon, style_class: 'z13-tile-icon', y_align: Clutter.ActorAlign.CENTER}));
            row.add_child(new St.Label({text: label, style_class: 'z13-tile-caption', y_align: Clutter.ActorAlign.CENTER}));
            box.add_child(row);
            box.add_child(chips);
            return box;
        };
        this._autoAc = new Chips(ac => this._setAutoswitch({ac}), true);
        this._autoBattery = new Chips(battery => this._setAutoswitch({battery}), true);
        sub.menu.addMenuItem(plain(grid([card('ac-adapter-symbolic', 'Plugged in', this._autoAc),
            card('battery-symbolic', 'On battery', this._autoBattery)], 2, 'z13-cards')));
        parent.addMenuItem(sub);
    }

    _buildSystem(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('System', true);
        sub.icon.icon_name = 'preferences-system-symbolic';
        this._toggleItems = new Map();
        for (const [key, label, method] of [['boot_sound', 'Boot sound', 'SetBootSound'],
            ['panel_overdrive', 'Panel overdrive', 'SetPanelOverdrive']]) {
            const sw = new PopupMenu.PopupSwitchMenuItem(label, false);
            sw.connect('toggled', (_i, on) => {
                if (!this._syncing)
                    this._call(method, '(b)', [on]);
            });
            sub.menu.addMenuItem(sw);
            this._toggleItems.set(key, sw);
        }

        this._odBattery = new PopupMenu.PopupSwitchMenuItem('Overdrive off on battery', false);
        this._odBattery.connect('toggled', (_i, on) => {
            if (!this._syncing)
                this._call('SetPowerSaving', '(b)', [on]);
        });
        sub.menu.addMenuItem(this._odBattery);

        this._flickerSwitch = new PopupMenu.PopupSwitchMenuItem('Fix flicker at high refresh rates', false);
        this._flickerSwitch.connect('toggled', (_i, on) => {
            if (!this._syncing)
                this._call('SetFlickerFix', '(b)', [on]);
        });
        sub.menu.addMenuItem(this._flickerSwitch);

        this._alertSwitch = new PopupMenu.PopupSwitchMenuItem('Warn when the APU stays hot', false);
        this._alertSwitch.connect('toggled', (_i, on) => {
            if (this._syncing)
                return;
            const a = this._state?.alerts ?? {};
            this._call('SetAlerts', '(bii)', [on, a.temp ?? 95, a.seconds ?? 60]);
        });
        sub.menu.addMenuItem(this._alertSwitch);

        sub.menu.addMenuItem(heading('Tablet mode'));
        this._tabletItems ??= new Map();
        sub.menu.addMenuItem(this._tabletSwitch('virtual_switch', 'Report when the keyboard is detached'));

        // Refresh rate is Mutter's, not the daemon's: the extension already lives
        // in the session, so it can switch it directly.
        this._ratesHeading = heading('Refresh rate');
        sub.menu.addMenuItem(this._ratesHeading);
        this._rates = new IconPicker(hz => this._setRefresh(hz));
        sub.menu.addMenuItem(this._rates);
        this._systemSub = sub;
        sub.menu.connect('open-state-changed', (_m, open) => {
            if (open)
                this._renderRates();
        });
        parent.addMenuItem(sub);
    }

    // ---- panel refresh rate (org.gnome.Mutter.DisplayConfig) ------------------
    //
    // DisplayConfig is served by GNOME Shell's own process. A *synchronous* call
    // from here would block the compositor waiting for a reply that only it can
    // send, freezing the desktop until the call times out. Every call below is
    // asynchronous, and the state is only read while the System submenu is open.

    _displayCall(method, args, replyType, done) {
        Gio.DBus.session.call('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
            'org.gnome.Mutter.DisplayConfig', method, args,
            replyType ? new GLib.VariantType(replyType) : null,
            Gio.DBusCallFlags.NONE, 5000, this._cancellable, (bus, res) => {
                if (this._cancellable.is_cancelled())
                    return;
                let value = null, error = null;
                try {
                    value = bus.call_finish(res);
                } catch (e) {
                    error = e;
                }
                done?.(value, error);
            });
    }

    _refreshRates(done) {
        this._displayCall('GetCurrentState', null,
            '(ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv})', (value, error) => {
                if (error || !value)
                    return done(null);
                const st = value.deepUnpack();
                const [, monitors] = st;
                for (const [[connector], modes, props] of monitors) {
                    if (!(props['is-builtin']?.deepUnpack?.() ?? connector.startsWith('eDP')))
                        continue;
                    const rates = new Set();
                    let current = null, size = null;
                    for (const [, w, h, refresh, , , mprops] of modes) {
                        rates.add(Math.round(refresh));
                        if (mprops['is-current']?.deepUnpack?.()) {
                            current = Math.round(refresh);
                            size = [w, h];
                        }
                    }
                    if (current === null)
                        return done(null); // panel switched off
                    return done({connector, current, size, state: st,
                        rates: [...rates].sort((x, y) => y - x)});
                }
                return done(null);
            });
    }

    _setRefresh(hz) {
        this._refreshRates(info => {
            if (!info || info.current === hz)
                return;
            const [serial, monitors, logical] = info.state;
            const currentMode = conn => {
                for (const [[c], modes] of monitors) {
                    if (c !== conn)
                        continue;
                    for (const [id, , , , , , mprops] of modes) {
                        if (mprops['is-current']?.deepUnpack?.())
                            return id;
                    }
                }
                return '';
            };
            // Each rate appears once per fixed/variable refresh mode: keep the current one.
            let modeId = null, fallback = null;
            const vrrOf = p => p['refresh-rate-mode']?.deepUnpack?.() ?? 'fixed';
            for (const [[conn], modes] of monitors) {
                if (conn !== info.connector)
                    continue;
                const cur = modes.find(m => m[6]['is-current']?.deepUnpack?.());
                for (const [id, w, h, refresh, , , mprops] of modes) {
                    if (w !== info.size[0] || h !== info.size[1] || Math.round(refresh) !== hz)
                        continue;
                    if (vrrOf(mprops) === vrrOf(cur[6]))
                        modeId = modeId ?? id;
                    else
                        fallback = fallback ?? id;
                }
            }
            modeId = modeId ?? fallback;
            if (!modeId)
                return;
            const config = logical.map(([x, y, scale, transform, primary, mons]) =>
                [x, y, scale, transform, primary,
                    mons.map(([conn]) => [conn, conn === info.connector ? modeId : currentMode(conn), {}])]);
            this._displayCall('ApplyMonitorsConfig',
                new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})', [serial, 1, config, {}]), null, (_v, error) => {
                    if (error) {
                        Main.notifyError('Z13 Control', `Could not switch to ${hz} Hz: ${error.message ?? error}`);
                        return this._renderRates();
                    }
                    this._displayCall('ConfirmConfiguration', new GLib.Variant('(b)', [true]), null,
                        () => this._renderRates());
                });
        });
    }

    _renderRates() {
        this._refreshRates(info => {
            this._rates.visible = this._ratesHeading.visible = Boolean(info);
            if (info) {
                this._rates.setChoices(info.rates.map(r => [r, `${r} Hz`, 'video-display-symbolic']));
                this._rates.setActive(info.current);
            }
        });
    }

    // ------------------------------------------------------------ daemon

    _setOnline(online) {
        this._online = online;
        if (online) {
            this._refresh();
        } else {
            this._state = null;
            this._render();
        }
        this._schedulePoll();
    }

    _dbus(method, signature, args, replyType, onReply, cancellable = this._cancellable) {
        this._bus.call(BUS_NAME, OBJECT_PATH, INTERFACE, method,
            signature ? new GLib.Variant(signature, args) : null,
            replyType ? new GLib.VariantType(replyType) : null,
            Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION, 120000, cancellable,
            (bus, res) => {
                if (cancellable.is_cancelled())
                    return;
                let value = null, error = null;
                try {
                    value = bus.call_finish(res);
                } catch (e) {
                    if (e instanceof GLib.Error)
                        Gio.DBusError.strip_remote_error(e);
                    error = e.message;
                }
                onReply?.(value, error);
            });
    }

    _call(method, signature, args) {
        this._dbus(method, signature, args, null, (_v, error) => {
            if (error) {
                if (!/not authorized|dismissed/i.test(error))
                    Main.notifyError('Z13 Control', error);
                this._refresh(); // show the truth again after a refused change
            }
        });
    }

    _getJson(method, onJson, cancellable = this._cancellable) {
        this._dbus(method, null, null, '(s)', (value, error) => {
            if (error || !value)
                return onJson(null);
            try {
                onJson(JSON.parse(value.deepUnpack()[0]));
            } catch (e) {
                logError(e, 'z13-control: bad reply');
                onJson(null);
            }
        }, cancellable);
    }

    _refresh() {
        if (!this._online || this._refreshPending)
            return;
        this._refreshPending = true;
        this._getJson('GetState', state => {
            this._refreshPending = false;
            if (!state)
                return;
            this._state = state;
            this._render();
        });
        this._pollTelemetry();
    }

    _schedulePoll() {
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
        if (!this._online)
            return;
        const interval = this.menu.isOpen ? TELEMETRY_OPEN_S : TELEMETRY_CLOSED_S;
        this._pollId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, interval, () => {
            this._pollTelemetry();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _pollTelemetry() {
        this._getJson('GetTelemetry', t => t && this._renderTelemetry(t));
    }

    /** Read what holds GPU memory now and every few seconds, only while the menu is open and shows it. */
    _syncGpuApps() {
        const want = this.menu.isOpen && this._online && this._state !== null && this._layout().includes('gpu_apps');
        if (want && !this._gpuAppsId) {
            this._pollGpuApps();
            this._gpuAppsId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, GPU_APPS_S, () => {
                this._pollGpuApps();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!want) {
            this._stopGpuApps();
        }
    }

    _pollGpuApps() {
        if (this._gpuAppsCancellable)
            return; // the last read has not come back yet
        // Its own, so closing the menu drops a read still on its way; destroying
        // the menu stops it too (_onDestroy).
        const cancellable = new Gio.Cancellable();
        this._gpuAppsCancellable = cancellable;
        this._getJson('GetGpuProcesses', g => {
            this._gpuAppsCancellable = null;
            if (g)
                this._cards.gpu_apps.set(g, this._gpuLabels());
        }, cancellable);
    }

    /** GPU id -> label while there is more than one GPU to tell apart, else null. */
    _gpuLabels() {
        const gpus = this._lastTelemetry?.gpus ?? [];
        return gpus.length > 1 ? new Map(gpus.map(g => [g.id, g.label || g.name || g.id])) : null;
    }

    _stopGpuApps() {
        if (this._gpuAppsId)
            GLib.source_remove(this._gpuAppsId);
        this._gpuAppsId = 0;
        this._gpuAppsCancellable?.cancel();
        this._gpuAppsCancellable = null;
    }

    // ------------------------------------------------------------ actions

    /** The active custom profile, or null while a stock one is active. */
    _activeProfile() {
        const s = this._state;
        return s ? s.profiles[s.active_profile] ?? null : null;
    }

    _setLighting(change) {
        const s = this._state;
        if (!s)
            return;
        const zone = s.lighting_zones.includes('keyboard') ? 'keyboard' : s.lighting_zones[0];
        const cur = s.lighting[zone] ?? {};
        const next = {...cur, ...change};
        this._call('SetLighting', '(sssss)', ['all', next.mode, next.color, next.color2 ?? '', next.speed]);
    }

    _setAutoswitch(change) {
        const a = {...this._state?.autoswitch, ...change};
        this._call('SetAutoswitch', '(bss)', [a.enabled, a.ac, a.battery]);
    }

    _applyTdpPreset(name) {
        const b = this._state?.tdp?.bounds;
        if (!b)
            return;
        const vals = TDP_PRESETS.find(([n]) => n === name)[1] ?? [b.pl1[1], b.pl2[1], b.pl3[1]];
        const keys = ['pl1', 'pl2', 'pl3'];
        const clamped = vals.map((v, i) => Math.min(b[keys[i]][1], Math.max(b[keys[i]][0], v)));
        this._call('SetTdp', '(siii)', ['', ...clamped]);
    }

    /** Keep PL1 ≤ PL2 ≤ PL3 while the user drags slider i. */
    _orderTdp(i) {
        const v = this._tdpSliders.map(s => s.value);
        for (let j = 0; j < 3; j++) {
            if ((j < i && v[j] > v[i]) || (j > i && v[j] < v[i]))
                this._tdpSliders[j].setValue(v[i]);
        }
        this._syncTdpWarning(this._tdpSliders[0].value);
    }

    _commitTdp() {
        const v = this._tdpSliders.map(s => s.value);
        this._call('SetTdp', '(siii)', ['', v[0], v[1], v[2]]);
    }

    _syncTdpWarning(pl1) {
        const safe = this._state?.tdp?.safe_max ?? 75;
        this._tdpWarning.visible = pl1 > safe;
        this._tdpWarning.label.text = `Above ${safe} W sustained needs admin approval\nand raises the fan floor`;
    }

    _openApp(page) {
        if (page) {
            try {
                GLib.spawn_command_line_async(`z13-control --page ${page}`);
                this.menu.close();
                return;
            } catch (e) {
                logError(e, 'z13-control: launching the app');
            }
        }
        const app = Shell.AppSystem.get_default().lookup_app(APP_ID);
        if (app)
            app.activate();
        else
            GLib.spawn_command_line_async('z13-control');
        this.menu.close();
    }

    /** The app's Customize dialog: the layout it saves comes back here through StateChanged. */
    _customize() {
        try {
            GLib.spawn_command_line_async('z13-control --customize');
        } catch (e) {
            Main.notifyError('Z13 Control', `Could not open Customize: ${e.message ?? e}`);
        }
        this.menu.close();
    }

    // ------------------------------------------------------------ rendering

    _render() {
        const s = this._state;
        const online = this._online && s !== null;
        this._offlineItem.visible = !this._online;
        this._controls.actor.visible = online;
        for (const r of Object.values(this._rings))
            r.visible = online;
        this._profilePill.visible = this._statsPower.visible = online;
        this._syncLayout();
        this._syncGpuApps();
        if (!online) {
            this._icon.icon_name = 'dialog-warning-symbolic';
            this._panelLabel.text = '';
            this._panelLabel.remove_style_class_name('hot');
            return;
        }

        ACCENT = accentOf(s.theme);
        this._profilePill.set_style(ACCENT ? `background-color: #${ACCENT}; color: #ffffff;` : null);
        this._syncing = true;
        try {
            const p = this._activeProfile();
            const base = s.active_base ?? s.firmware_profile;
            this._icon.icon_name = PROFILE_ICONS[base] ?? PROFILE_ICONS.balanced;
            this._profilePillIcon.icon_name = PROFILE_ICONS[base] ?? PROFILE_ICONS.balanced;
            this._profilePillLabel.text = p ? s.active_profile : title(s.active_profile);

            this._renderProfiles(s);
            this._renderPower(s, p);
            this._renderCpu(s, p);
            this._renderGpu(s, p);
            this._renderFans(s, p);
            this._renderLighting(s);
            this._renderLightingAuto(s);
            this._alertSwitch.setToggleState(Boolean(s.alerts?.enabled));
            if (this._systemSub?.menu.isOpen)
                this._renderRates();
            this._renderBattery(s);
            this._renderAutoswitch(s);
            for (const [key, sw] of this._toggleItems) {
                const v = s.toggles[key];
                sw.visible = v !== null && v !== undefined;
                sw.setToggleState(Boolean(v));
            }
            this._odBattery.visible = s.toggles.panel_overdrive !== null && s.toggles.panel_overdrive !== undefined;
            this._odBattery.setToggleState(Boolean(s.power_saving?.overdrive_off_on_battery));
            const ff = s.flicker_fix ?? {};
            this._flickerSwitch.visible = Boolean(ff.supported);
            this._flickerSwitch.setToggleState(Boolean(ff.configured));
            this._flickerSwitch.label.text = ff.restart_needed
                ? 'Fix flicker at high refresh rates (restart to apply)' : 'Fix flicker at high refresh rates';
            const tb = s.tablet ?? {};
            this._tabletItems.get('virtual_switch').setSensitive(Boolean(tb.virtual_switch_available));
            this._tabletItems.get('virtual_switch').setToggleState(Boolean(tb.virtual_switch));
            this._tabletItems.get('folio_touchpad').setToggleState(tb.folio_touchpad !== false);
            this._tabletItems.get('touchpad_off_with_mouse').setToggleState(Boolean(tb.touchpad_off_with_mouse));
            this._setStatus(this._touchpadSub, tb.folio_touchpad === false ? 'Off'
                : tb.touchpad_present === false ? 'Keyboard detached'
                    : tb.external_mouse ? 'Off while mouse connected' : 'On');
        } finally {
            this._syncing = false;
        }
        if (this._lastTelemetry)
            this._renderTelemetry(this._lastTelemetry);
    }

    /** The Overview's keys, in order: the daemon's, or the default from one that keeps none. */
    _layout() {
        const layout = this._state?.overview?.layout;
        return Array.isArray(layout) ? layout : DEFAULT_LAYOUT;
    }

    /** Lay the tiles and cards out as the layout says; a no-op while it says the same. */
    _syncLayout() {
        const online = this._online && this._state !== null;
        const layout = online ? this._layout() : [];
        const npu = npuPresent(this._state, this._lastTelemetry);
        const keys = layout.filter(k => drawable(k) && (k !== 'npu' || npu));
        const sig = keys.join(' ');
        if (sig !== this._tileKeys) {
            this._tileKeys = sig;
            this._tileGrid.destroy_all_children();
            this._tiles = new Map();
            // Two columns; an odd one out at the end takes the whole row.
            keys.forEach((key, i) => {
                const kind = TILE_KINDS[splitKey(key)[0]];
                const tile = new Tile(typeof kind.icon === 'function' ? kind.icon() : kind.icon,
                    tileCaption(key, this._lastTelemetry, this._state), {strip: Boolean(kind.strip)});
                const wide = i === keys.length - 1 && keys.length % 2 === 1;
                this._tileGrid.layout_manager.attach(tile, i % 2, Math.floor(i / 2), wide ? 2 : 1, 1);
                this._tiles.set(key, tile);
            });
        }
        this._tileGrid.visible = keys.length > 0;

        const cards = layout.filter(k => k in this._cards);
        // Raised one after the other, which leaves them in the layout's order.
        for (const key of cards)
            this._cardBox.set_child_above_sibling(this._cards[key], null);
        for (const [key, card] of Object.entries(this._cards))
            card.visible = cards.includes(key) && !card.empty;
        this._cardBox.visible = cards.length > 0;
        if (this.menu.isOpen)
            this._fitReadout();
    }

    /** Dim value shown at the right of a submenu row, before its arrow. */
    _setStatus(sub, text) {
        if (!sub._z13Status) {
            sub._z13Status = new St.Label({style_class: 'z13-status', y_align: Clutter.ActorAlign.CENTER});
            sub.insert_child_below(sub._z13Status, sub._triangleBin);
        }
        sub._z13Status.text = text;
    }

    _profileNames(s) {
        return [...s.stock_profiles, ...Object.keys(s.profiles)];
    }

    _renderProfiles(s) {
        this._profilePicker.setChoices(this._profileNames(s).map(name => {
            const stock = s.stock_profiles.includes(name);
            return [name, stock ? title(name) : name,
                stock ? PROFILE_ICONS[name] : 'emblem-system-symbolic'];
        }));
        this._profilePicker.setActive(s.active_profile);
    }

    _renderPower(s, p) {
        const t = s.tdp;
        const available = Boolean(t && t.backend);
        this._powerSub.visible = available;
        const busy = this._tdpSliders.some(sl => sl.busy);
        if (available) {
            const values = p?.tdp ?? t.current ?? t.firmware_default ?? [60, 75, 86];
            ['pl1', 'pl2', 'pl3'].forEach((k, i) => {
                const sl = this._tdpSliders[i];
                sl.setRange(t.bounds[k][0], t.bounds[k][1]);
                if (!busy)
                    sl.setValue(values[i]);
            });
            this._tdpMode.label.text = p?.tdp ? `Custom · ${values.join(' / ')} W`
                : `Firmware-managed · ${values.join(' / ')} W`;
            const preset = p?.tdp
                ? TDP_PRESETS.find(([, v]) => v && JSON.stringify(v) === JSON.stringify(p.tdp))?.[0] ?? null
                : 'auto';
            this._tdpPresets.setActive(preset);
            this._setStatus(this._powerSub, `${values[0]} W`);
            this._syncTdpWarning(busy ? this._tdpSliders[0].value : values[0]);
        }
        for (const w of [this._tdpMode, this._tdpPresets, ...this._tdpSliders])
            w.visible = available;
        if (!available)
            this._tdpWarning.visible = false;
    }

    _renderCpu(s, p) {
        const cpu = s.cpu || {};
        this._cpuSub.visible = Boolean(cpu.available);
        if (!this._cpuSub.visible)
            return;
        const cur = cpu.current || {};
        const choices = (cpu.choices || []).map(k => [k, EPP_TITLES[k] || k, EPP_ICONS[k] || 'emblem-system-symbolic']);
        this._eppPicker.setChoices(choices);
        this._eppPicker.setActive(cur.epp ?? null);
        this._boostSwitch.setToggleState(cur.boost !== false);
        this._boostSwitch.visible = Boolean(cpu.boost_supported);

        const b = cpu.bounds || {};
        const ranged = has(b.min) && has(b.max);
        const busy = this._freqSliders.some(sl => sl.busy);
        this._freqSliders.forEach((sl, i) => {
            sl.visible = ranged;
            if (!ranged)
                return;
            sl.setRange(b.min / 1000, b.max / 1000);
            const khz = i === 0 ? cur.min_freq_khz : cur.max_freq_khz;
            if (!busy && has(khz))
                sl.setValue(khz / 1000);
        });

        const own = p?.cpu && Object.values(p.cpu).some(v => v !== null && v !== undefined);
        const mhz = khz => (has(khz) ? Math.round(khz / 1000) : '—');
        this._cpuStatus.label.text = `${own ? 'Custom' : 'Firmware-managed'} · ${EPP_TITLES[cur.epp] || cur.epp || '—'}` +
            ` · ${mhz(cur.min_freq_khz)}–${mhz(cur.max_freq_khz)} MHz`;
        this._setStatus(this._cpuSub, cur.cur_mhz ? `${cur.cur_mhz} MHz` : '');
    }

    _renderGpu(s, p) {
        const gpu = s.gpu || {};
        this._gpuSub.visible = Boolean(gpu.available);
        if (!this._gpuSub.visible)
            return;
        this._gpuPicker.setChoices((gpu.levels || []).map(k => [k, GPU_TITLES[k] || title(k),
            GPU_ICONS[k] || 'emblem-system-symbolic']));
        this._gpuPicker.setActive(gpu.level ?? null);
        const own = has(p?.gpu?.level);
        this._gpuReset.visible = own;
        const clocks = gpu.clocks || [];
        const range = clocks.length ? ` · ${clocks[0]}–${clocks[clocks.length - 1]} MHz` : '';
        this._gpuStatus.label.text = `${own ? 'Custom' : 'Profile default'} · ${GPU_TITLES[gpu.level] || gpu.level || '—'}${range}`;
        this._setStatus(this._gpuSub, GPU_TITLES[gpu.level] || gpu.level || '');
    }

    _renderFans(s, p) {
        this._fansSub.visible = Boolean(s.fans?.available);
        if (!this._fansSub.visible)
            return;
        const current = s.fans.selected;
        this._fanPicker.setActive(current === 'custom' ? null : current);
        const floored = p?.tdp && p.tdp[0] > (s.tdp?.safe_max ?? 75);
        const curve = p?.effective_fan_curve ?? p?.fan_curve ?? null;
        this._fanCurve.set(curve, floored ? s.fans.floor_curve : null);
        const base = title(p ? p.base : s.active_profile);
        const name = FAN_TITLES[current] ?? 'Custom';
        const floor = floored ? ' · raised to the fan floor' : '';
        this._fanStatus.label.text = s.fans.firmware
            ? `The ${base} profile's own fan table`
            : p?.fan_match ? `${name} curve, matching the power limits${floor}`
            : current === 'custom' ? `Custom curve${floor}` : `${name} curve${floor}`;
        this._setStatus(this._fansSub, name);
    }

    _renderLighting(s) {
        const zones = s.lighting_zones ?? [];
        this._lightSub.visible = zones.length > 0;
        if (!zones.length)
            return;
        const l = s.lighting;
        if (!this._brightness.busy)
            this._brightness.setValue(l.brightness);
        this._zonePicker.setChoices(zones.map(z => [z, title(z), ZONE_ICONS[z] ?? 'keyboard-brightness-symbolic']));
        this._zonePicker.setActiveSet(zones.filter(z => l[z]?.enabled));
        const cur = l[zones.includes('keyboard') ? 'keyboard' : zones[0]] ?? {};
        this._modes.setActive(cur.mode);
        this._swatches.setActive(cur.color);
        this._speeds.setActive(cur.speed);
        const sup = Object.values(s.lighting_suppressed ?? {}).some(list => list.length);
        this._lightPreview.set({...cur, brightness: l.brightness,
            on: zones.some(z => l[z]?.enabled) && !sup});
        this._setStatus(this._lightSub, BRIGHTNESS[l.brightness] ?? '');
    }

    _renderBattery(s) {
        const limit = s.battery_limit;
        this._batterySub.visible = limit !== null && limit !== undefined;
        if (!this._batterySub.visible)
            return;
        if (!this._charge.busy)
            this._charge.setValue(limit);
        this._chargePicker.setActive(CHARGE_PRESETS.includes(limit) ? limit : null);
        this._batteryTile.bar.setMarker(limit / 100);
        this._renderBatteryTile();
        this._setStatus(this._batterySub, `Limit ${limit}%`);
    }

    _renderBatteryTile() {
        const t = this._lastTelemetry;
        const limit = this._state?.battery_limit;
        if (!t || limit === null || limit === undefined)
            return;
        const pct = t.battery_pct;
        const power = has(t.battery_power) && t.battery_power > 0 ? ` · ${t.battery_power.toFixed(1)} W` : '';
        this._batteryTile.set(fmt(pct, '%'), (pct ?? 0) / 100, has(pct) && pct <= 15 && !charging(t.battery_status) ? 2 : 0,
            `${t.battery_status ?? (t.on_ac ? 'Plugged in' : 'On battery')}${power} · stops charging at ${limit}%`);
    }

    _renderLightingAuto(s) {
        const zones = s.lighting_zones ?? [];
        for (const zone of ['keyboard', 'lightbar']) {
            const a = s.lighting_auto?.[zone] ?? {};
            const present = zones.includes(zone);
            this._autoHeadings.get(zone).visible = present;
            for (const key of ['off_on_battery', 'idle_minutes', 'off_when_detached']) {
                const sw = this._autoLight.get(`${zone}:${key}`);
                sw.visible = present;
                sw.setToggleState(Boolean(a[key]));
            }
        }
        const sup = new Set([...(s.lighting_suppressed?.keyboard ?? []), ...(s.lighting_suppressed?.lightbar ?? [])]);
        const why = {battery: 'on battery', idle: 'idle', detached: 'keyboard detached'};
        const off = !(s.lighting.keyboard.enabled || s.lighting.lightbar.enabled);
        this._setStatus(this._lightSub, sup.size
            ? `Off · ${[...sup].map(x => why[x] ?? x).join(', ')}`
            : (off ? 'Off' : title(BRIGHTNESS[s.lighting.brightness] ?? '')));
    }

    _renderAutoswitch(s) {
        const a = s.autoswitch;
        const choices = this._profileNames(s).map(n => [n, s.stock_profiles.includes(n) ? title(n) : n]);
        this._autoSwitch.setToggleState(Boolean(a.enabled));
        this._autoAc.setChoices(choices);
        this._autoBattery.setChoices(choices);
        this._autoAc.setActive(a.ac);
        this._autoBattery.setActive(a.battery);
        this._setStatus(this._autoSub, a.enabled ? 'On' : 'Off');
    }

    _renderTelemetry(t) {
        const sourceChanged = this._lastTelemetry?.on_ac !== t.on_ac;
        this._lastTelemetry = t;
        if (sourceChanged)
            this._renderSleep();
        const temp = t.apu_temp;
        this._fanCurve.setTemp(has(temp) ? temp : null);
        this._renderBatteryTile();
        this._panelLabel.text = has(temp) ? `${Math.round(temp)}°` : '';
        if (tempLevel(temp) === 2)
            this._panelLabel.add_style_class_name('hot');
        else
            this._panelLabel.remove_style_class_name('hot');
        if (!this._state)
            return;

        // Hero: three temperature dials and the package power.
        const dial = (key, value) => {
            const r = this._rings[key];
            r.visible = has(value) || key === 'cpu';
            r.value.text = has(value) ? `${Math.round(value)}°` : '—';
            r.set(has(value) ? value / TEMP_MAX : 0, tempLevel(value));
        };
        dial('cpu', temp);
        dial('apu', t.package_temp);
        dial('gpu', t.gpu_temp);
        this._statsPower.text = `${fmt(t.apu_power, ' W', 1)} package power`;

        // The Overview's tiles, each reading its own part of the telemetry.
        this._cards.sensors.set(Array.isArray(t.sensors) ? t.sensors : []);
        this._syncLayout();
        for (const [key, tile] of this._tiles) {
            tile.setCaption(tileCaption(key, t, this._state));
            tile.set(...readTile(key, t, this._state));
        }

        if (this._cpuSub.visible && has(t.cpu_mhz))
            this._setStatus(this._cpuSub, `${t.cpu_mhz} MHz`);
        if (this._gpuSub.visible && has(t.gpu_mhz)) {
            const level = GPU_TITLES[t.gpu_level] || t.gpu_level;
            this._setStatus(this._gpuSub, `${level ? `${level} · ` : ''}${t.gpu_mhz} MHz`);
        }
    }

    // Runs however the button goes, also when the shell itself tears it down.
    _onDestroy() {
        // Offline first: destroying the menu below closes it if it is open, and the
        // close handler would otherwise schedule a fresh poll after this cleanup.
        this._online = false;
        this._state = null;
        this._cancellable.cancel();
        this._stopGpuApps();
        if (this._appWatchId)
            Gio.bus_unwatch_name(this._appWatchId);
        this._appWatchId = 0;
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
        if (this._watchId)
            Gio.bus_unwatch_name(this._watchId);
        this._watchId = 0;
        if (this._signalId)
            this._bus.signal_unsubscribe(this._signalId);
        this._signalId = 0;
        this._sleep?.disconnect();
        super._onDestroy();
    }
});

export default class Z13ControlExtension extends Extension {
    enable() {
        this._indicator = new Z13Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
