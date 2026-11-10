// ng/widgets.js — UI widgets ported from wabibito/z13-control v0.1.3
// extension.js (Copyright 2026 NA Research, Apache License 2.0 — see
// ATTRIBUTION.md). Copied faithfully; only imports/exports added.
//
// Pure presentation: no D-Bus, no socket, no daemon knowledge.

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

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


// --- exports for the ported indicator ---------------------------------------
export {
    // widgets
    SliderItem, Chips, ChipsItem, SwatchesItem, Bar, Ring, CoreStrip,
    plain,
    Tile, SensorsCard, GpuAppsCard, IconPicker, FanCurveArea, LightPreview,
    heading, grid,
    // helpers + icons
    fanIcon, themedIcon, cpuIcon, npuIcon, scienceIcon, ramIcon, speedIcon,
    netIcon, diskIcon, videoIcon, waitIcon, sensorIcon,
    title, fmt, has, size, ratio, mhzText, joined, rateText,
};
