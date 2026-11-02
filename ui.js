// ui.js — Z13 Control indicator for the GNOME Shell top bar.
//
// Verified against GNOME Shell 50 (gitlab.gnome.org/GNOME/gnome-shell, js/ui):
//   - PanelMenu.Button._init(menuAlignment, nameText [, dontCreateMenu])
//     provides the panel button AND this.menu (a PopupMenu.PopupMenu)
//   - PopupMenuBase.box is an St.BoxLayout — arbitrary widgets allowed
//   - St.Widget.add/remove_style_pseudo_class
//   - St.BoxLayout {vertical}, St.Button, St.Label
//     (there is no St.HBox/VBox, no St.Slider, no St.Switch)
//
// Mirrors z13gui-plus features: profile, fan mode, TDP, battery limit,
// lighting (mode/colors/speed/brightness), telemetry overview.
// Controls are shown only for capabilities the daemon reports.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

// ── z13gui-plus feature constants ────────────────────────────────────

const PROFILES = ['quiet', 'balanced', 'performance'];
const FAN_PRESETS = ['auto', 'balanced', 'turbo'];
const BATTERY_PRESETS = [100, 80, 60];
const TDP_PRESETS = [45, 60, 70, 75, 80, 90]; // watts; > TDP_SAFE_W requires force
const TDP_SAFE_W = 75;
const RGB_MODES = ['static', 'breathe', 'cycle', 'rainbow', 'strobe'];
const SPEEDS = ['slow', 'normal', 'fast'];
const BRIGHTNESS = [1, 2, 3]; // Low / Medium / High
const COLOR_PRESETS = [
    'ff0000', 'ff8800', 'ffff00', '00ff00',
    '00ffff', '0000ff', 'aa00ff', 'ffffff',
];

// Named fan curves, mirroring z13gui-plus internal/gui/sync.go fanPresetPoints.
const FAN_CURVES = {
    balanced: '30:13,45:25,55:51,65:89,75:140,82:191,88:229,95:255',
    turbo: '30:76,45:128,55:178,65:216,75:242,80:255,85:255,90:255',
};

// Mode-dependent lighting sub-sections, mirroring modeVisMap {color1, color2, speed}.
/** Toggle button "Label: AN/AUS"; state synced via setToggle(). */
function makeToggleButton(label, onToggle) {
    const btn = new St.Button({
        label: `${label}: –`,
        can_focus: true,
        x_expand: true,
        style_class: 'z13-btn',
    });
    btn.connect('clicked', onToggle);
    btn._toggleLabel = label;
    return btn;
}

function setToggle(btn, on) {
    btn.label = `${btn._toggleLabel}: ${on ? 'AN' : 'AUS'}`;
    if (on)
        btn.add_style_pseudo_class('active');
    else
        btn.remove_style_pseudo_class('active');
}

const MODE_VIS = {
    static: { color1: true, color2: false, speed: false },
    breathe: { color1: true, color2: true, speed: true },
    cycle: { color1: false, color2: false, speed: true },
    rainbow: { color1: false, color2: false, speed: true },
    strobe: { color1: true, color2: false, speed: true },
    off: { color1: false, color2: false, speed: false },
};

// Thermal status thresholds (overview.go): WARM at 85 °C, HOT at 95 °C.
const THERMAL_WARN_C = 85;
const THERMAL_HOT_C = 95;

const TELEM_ROWS = [
    ['cpu_temp', 'CPU', ' °C'],
    ['gpu_temp', 'GPU', ' °C'],
    ['cpu_fan_rpm', 'Fan 1', ' rpm'],
    ['gpu_fan_rpm', 'Fan 2', ' rpm'],
    ['cpu_util', 'CPU Last', ' %'],
    ['gpu_util', 'GPU Last', ' %'],
    ['apu_power_w', 'APU', ' W'],
];

// ── builders (plain functions, no GObject subclassing needed) ────────

function sectionTitle(text) {
    return new St.Label({
        text: text.toUpperCase(),
        style_class: 'z13-section',
    });
}

/**
 * Mutually-exclusive button row. Returns {actor, setActive(value)}.
 */
// Undervolt (Curve Optimizer) offsets in millivolts (0 = stock).
const UV_PRESETS = [0, -5, -10, -15, -20, -25, -30];

// Fixed eDP-1 refresh rates (z13gui-plus refreshRates).
const REFRESH_RATES = [60, 180];

function makeButtonGroup(options, onPick, styleClass = 'z13-group') {
    const box = new St.BoxLayout({ style_class: styleClass });
    const buttons = new Map();

    for (const opt of options) {
        const btn = new St.Button({
            label: opt.label,
            can_focus: true,
            x_expand: true,
            style_class: 'z13-btn',
        });
        if (opt.style)
            btn.style = opt.style;
        btn.connect('clicked', () => onPick(opt.value));
        buttons.set(opt.value, btn);
        box.add_child(btn);
    }

    return {
        actor: box,
        setActive(value) {
            for (const [v, btn] of buttons) {
                if (v === value)
                    btn.add_style_pseudo_class('active');
                else
                    btn.remove_style_pseudo_class('active');
            }
        },
    };
}

// ── the indicator ────────────────────────────────────────────────────

export const Z13Indicator = GObject.registerClass(
class Z13Indicator extends PanelMenu.Button {
    _init(ext) {
        super._init(0.5, 'Z13 Control');

        this._ext = ext;

        // ROG logo in the panel; the label only carries the offline ✕ marker.
        const iconFile = Gio.File.new_for_path(
            `${ext.path}/assets/rog-${St.Settings.get().color_scheme === St.SystemColorScheme.PREFER_LIGHT ? 'black' : 'white'}.png`);
        this._logo = new St.Icon({
            gicon: new Gio.FileIcon({ file: iconFile }),
            style_class: 'z13-logo',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._label = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'z13-panel-label',
        });
        const panelBox = new St.BoxLayout({ style_class: 'z13-panel' });
        panelBox.add_child(this._logo);
        panelBox.add_child(this._label);
        this.add_child(panelBox);

        this._buildMenu();
    }

    _buildMenu() {
        const send = (cmd, fields) => this._ext.send(cmd, fields);
        const apply = fields => this._sendLighting(fields);

        const content = new St.BoxLayout({
            vertical: true,
            style_class: 'z13-content',
        });

        // Offline notice
        this._offline = new St.Label({
            text: 'z13ctl-plus Daemon nicht erreichbar',
            style_class: 'z13-offline',
        });
        this._offline.hide();
        content.add_child(this._offline);

        // ── Profil ──
        content.add_child(sectionTitle('Profil'));
        this._profileGroup = makeButtonGroup(
            PROFILES.map(p => ({ value: p, label: p[0].toUpperCase() + p.slice(1) })),
            v => send('profile', { Set: v }));
        content.add_child(this._profileGroup.actor);

        // ── Lüfter ──
        this._fanSection = sectionTitle('Lüfter');
        content.add_child(this._fanSection);
        this._fanGroup = makeButtonGroup(
            FAN_PRESETS.map(f => ({ value: f, label: f[0].toUpperCase() + f.slice(1) })),
            v => {
                if (v === 'auto')
                    send('fancurve-reset', {});
                else
                    send('fancurve', { Set: FAN_CURVES[v] });
            });
        const fanCol = new St.BoxLayout({ vertical: true, style_class: 'z13-col' });
        fanCol.add_child(this._fanGroup.actor);
        this._fanSafety = new St.Label({
            text: '',
            style_class: 'z13-warning',
        });
        this._fanSafety.hide();
        fanCol.add_child(this._fanSafety);
        content.add_child(fanCol);

        // ── TDP ──
        this._tdpSection = sectionTitle('TDP');
        content.add_child(this._tdpSection);
        this._tdpGroup = makeButtonGroup(
            TDP_PRESETS.map(w => ({ value: w, label: `${w}W` })),
            w => send('tdp', { Set: String(w), force: w > TDP_SAFE_W }));
        content.add_child(this._tdpGroup.actor);

        // TDP reset (back to profile defaults)
        this._tdpResetBtn = new St.Button({
            label: 'TDP zurücksetzen',
            can_focus: true,
            x_expand: true,
            style_class: 'z13-btn z13-mini',
        });
        this._tdpResetBtn.connect('clicked', () => send('tdp-reset', {}));
        content.add_child(this._tdpResetBtn);

        // ── CPU-Boost / Undervolt (requires cpu_power / ryzen_smu) ──
        this._boostSection = sectionTitle('CPU');
        content.add_child(this._boostSection);
        this._boostGroup = makeButtonGroup(
            [true, false].map(on => ({
                value: on,
                label: on ? 'AN' : 'AUS',
            })),
            on => send('cpu-boost', { Set: on ? '1' : '0' }));
        content.add_child(this._boostGroup.actor);

        this._uvSection = sectionTitle('Undervolt (Curve Optimizer)');
        content.add_child(this._uvSection);
        this._uvGroup = makeButtonGroup(
            UV_PRESETS.map(v => ({
                value: v,
                label: v === 0 ? 'Stock' : `${v}`,
            })),
            v => send('undervolt', { Set: String(v) }));
        content.add_child(this._uvGroup.actor);
        this._uvResetBtn = new St.Button({
            label: 'Undervolt zurücksetzen',
            can_focus: true,
            x_expand: true,
            style_class: 'z13-btn z13-mini',
        });
        this._uvResetBtn.connect('clicked', () => send('undervolt-reset', {}));
        content.add_child(this._uvResetBtn);

        // ── Beleuchtung ──
        this._lightSection = sectionTitle('Beleuchtung');
        content.add_child(this._lightSection);
        this._lightBox = new St.BoxLayout({ vertical: true, style_class: 'z13-col' });

        this._modeGroup = makeButtonGroup(
            [
                ...RGB_MODES.map(m => ({
                    value: m, label: m[0].toUpperCase() + m.slice(1),
                })),
                { value: 'off', label: 'Aus' },
            ],
            v => {
                if (v === 'off')
                    send('off', {});
                else
                    apply({ mode: v });
            });
        this._lightBox.add_child(this._modeGroup.actor);

        // Color presets (color1; color2 only for breathe)
        this._colorRow = new St.BoxLayout({ vertical: true, style_class: 'z13-col' });
        this._colorGroup = makeButtonGroup(
            COLOR_PRESETS.map(hex => ({
                value: hex,
                label: '●',
                style: `color: #${hex};`,
            })),
            hex => apply({ color: hex }),
            'z13-group z13-colors');
        this._colorRow.add_child(this._colorGroup.actor);
        this._lightBox.add_child(this._colorRow);

        // color2 (breathe second color), same presets
        this._color2Row = new St.BoxLayout({ vertical: true, style_class: 'z13-col' });
        this._color2Row.add_child(new St.Label({
            text: '2. Farbe',
            style_class: 'z13-name',
        }));
        this._color2Group = makeButtonGroup(
            COLOR_PRESETS.map(hex => ({
                value: hex,
                label: '●',
                style: `color: #${hex};`,
            })),
            hex => apply({ color2: hex }),
            'z13-group z13-colors');
        this._color2Row.add_child(this._color2Group.actor);
        this._lightBox.add_child(this._color2Row);

        this._speedRow = new St.BoxLayout({ vertical: true, style_class: 'z13-col' });
        this._speedGroup = makeButtonGroup(
            SPEEDS.map(s => ({
                value: s,
                label: { slow: 'Langsam', normal: 'Normal', fast: 'Schnell' }[s],
            })),
            v => apply({ speed: v }));
        this._speedRow.add_child(this._speedGroup.actor);
        this._lightBox.add_child(this._speedRow);

        this._brightnessRow = new St.BoxLayout({ vertical: true, style_class: 'z13-col' });
        this._brightnessGroup = makeButtonGroup(
            BRIGHTNESS.map(n => ({
                value: n,
                label: { 1: 'Niedrig', 2: 'Mittel', 3: 'Hoch' }[n],
            })),
            v => apply({ brightness: v }));
        this._brightnessRow.add_child(this._brightnessGroup.actor);
        this._lightBox.add_child(this._brightnessRow);
        content.add_child(this._lightBox);

        // ── Akku-Limit ──
        this._battSection = sectionTitle('Akku-Limit');
        content.add_child(this._battSection);
        this._battGroup = makeButtonGroup(
            BATTERY_PRESETS.map(p => ({
                value: p,
                label: `${{ 100: 'Standard', 80: 'Balanced', 60: 'Max Life' }[p]} ${p}%`,
            })),
            v => send('batterylimit', { Set: String(v) }));
        content.add_child(this._battGroup.actor);

        // ── System (display + boot) ──
        content.add_child(sectionTitle('System'));

        this._refreshGroup = makeButtonGroup(
            REFRESH_RATES.map(hz => ({ value: hz, label: `${hz}Hz` })),
            hz => send('refresh-rate', { Set: String(hz) }));
        content.add_child(this._refreshGroup.actor);

        this._odBtn = makeToggleButton('Panel-Overdrive', () => {
            const on = !(this._ext.state?.panel_overdrive > 0);
            send('paneloverdrive', { Set: on ? '1' : '0' });
        });
        content.add_child(this._odBtn);

        this._bootBtn = makeToggleButton('Boot-Sound', () => {
            const on = !(this._ext.state?.boot_sound > 0);
            send('bootsound', { Set: on ? '1' : '0' });
        });
        content.add_child(this._bootBtn);

        // ── Presets & Automatik ──
        this._presetSection = sectionTitle('Presets');
        content.add_child(this._presetSection);
        this._presetBox = new St.BoxLayout({ vertical: true, style_class: 'z13-col' });
        this._presetSign = '';
        this._presetRows = null;
        content.add_child(this._presetBox);

        // Automation toggle (assignment happens via AC/BAT chips per preset)
        this._autoBtn = new St.Button({
            label: 'Automatik: –',
            can_focus: true,
            x_expand: true,
            style_class: 'z13-btn',
        });
        this._autoBtn.connect('clicked', () => {
            const pol = this._ext.state?.power_policy;
            const enable = !(pol?.enabled ?? false);
            this._ext.send('power-policy-set', {
                Enabled: enable,
                // Empty strings preserve current assignments / pick recommended.
                ACPreset: '',
                BatPreset: '',
            });
        });
        content.add_child(this._autoBtn);

        this._saveBtn = new St.Button({
            label: 'Aktuelle Einstellungen als Preset speichern',
            can_focus: true,
            x_expand: true,
            style_class: 'z13-btn',
        });
        this._saveBtn.connect('clicked', () => {
            const d = new Date();
            const name = `Gespeichert ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
            this._ext.send('preset-save', { Name: name });
        });
        content.add_child(this._saveBtn);

        this._recommendBtn = new St.Button({
            label: 'Empfohlene Presets erstellen',
            can_focus: true,
            x_expand: true,
            style_class: 'z13-btn',
        });
        this._recommendBtn.connect('clicked', () =>
            this._ext.send('restore-recommended', {}));
        this._recommendBtn.hide();
        content.add_child(this._recommendBtn);

        // ── Telemetrie ──
        content.add_child(sectionTitle('Telemetrie'));

        // Status pill + context strip (mirrors z13gui-plus overview hero)
        const statusRow = new St.BoxLayout({ style_class: 'z13-row z13-status' });
        this._statusPill = new St.Label({ text: 'NORMAL', style_class: 'z13-pill' });
        this._statusContext = new St.Label({
            text: '',
            style_class: 'z13-context',
            x_expand: true,
        });
        statusRow.add_child(this._statusPill);
        statusRow.add_child(this._statusContext);
        content.add_child(statusRow);

        this._telemBox = new St.BoxLayout({ vertical: true, style_class: 'z13-col' });
        this._telemLabels = new Map();
        for (const [key, name, unit] of TELEM_ROWS) {
            const value = new St.Label({
                text: '–',
                style_class: 'z13-value',
                x_expand: true,
                x_align: Clutter.ActorAlign.END,
            });
            this._telemLabels.set(key, { value, unit });
            const row = new St.BoxLayout({ style_class: 'z13-row' });
            row.add_child(new St.Label({ text: name, style_class: 'z13-name' }));
            row.add_child(value);
            this._telemBox.add_child(row);
        }
        content.add_child(this._telemBox);

        // Static menu content — no scrolling, the popup sizes itself.
        this.menu.box.add_child(content);

        // Refresh whenever the menu opens.
        this.menu.connect('open-state-changed', (menu, open) => {
            if (open)
                this._ext.refreshState();
        });
    }

    /** Rebuild the preset rows when the preset list changes; refresh states otherwise. */
    _updatePresets(state) {
        const presets = state.presets ?? {};
        const names = Object.keys(presets).sort();
        const pol = state.power_policy;

        const hasPresets = names.length > 0;
        this._presetSection.visible = hasPresets;
        this._presetBox.visible = hasPresets;
        this._autoBtn.visible = hasPresets;
        this._saveBtn.visible = hasPresets;
        this._recommendBtn.visible = !hasPresets;

        this._autoBtn.label = pol?.enabled ? 'Automatik: AN' : 'Automatik: AUS';
        if (pol?.enabled)
            this._autoBtn.add_style_pseudo_class('active');
        else
            this._autoBtn.remove_style_pseudo_class('active');

        const sign = names.join('|');
        if (sign !== this._presetSign) {
            this._presetSign = sign;
            this._presetBox.destroy_all_children();
            this._presetRows = new Map();

            for (const name of names) {
                const row = new St.BoxLayout({ style_class: 'z13-row z13-preset-row' });

                const applyBtn = new St.Button({
                    label: name,
                    can_focus: true,
                    x_expand: true,
                    style_class: 'z13-btn',
                });
                applyBtn.connect('clicked', () =>
                    this._ext.send('preset-apply', { Name: name }));

                const acBtn = new St.Button({
                    label: 'AC',
                    can_focus: true,
                    style_class: 'z13-btn z13-mini',
                });
                acBtn.connect('clicked', () =>
                    this._ext.send('power-policy-set', {
                        Enabled: true,
                        ACPreset: name,
                        BatPreset: pol?.battery_preset ?? '',
                    }));

                const batBtn = new St.Button({
                    label: 'BAT',
                    can_focus: true,
                    style_class: 'z13-btn z13-mini',
                });
                batBtn.connect('clicked', () =>
                    this._ext.send('power-policy-set', {
                        Enabled: true,
                        ACPreset: pol?.ac_preset ?? '',
                        BatPreset: name,
                    }));

                // Delete with two-step arm-confirm (no dialogs in shell menus).
                // The daemon refuses to delete presets assigned by the policy.
                const delBtn = new St.Button({
                    label: '✕',
                    can_focus: true,
                    style_class: 'z13-btn z13-mini z13-del',
                });
                delBtn._armed = false;
                delBtn._armTimer = 0;
                delBtn.connect('clicked', () => {
                    if (!delBtn._armed) {
                        delBtn._armed = true;
                        delBtn.label = 'Wirklich?';
                        delBtn.add_style_pseudo_class('active');
                        delBtn._armTimer = GLib.timeout_add_seconds(
                            GLib.PRIORITY_DEFAULT, 4, () => {
                                delBtn._armed = false;
                                delBtn.label = '✕';
                                delBtn.remove_style_pseudo_class('active');
                                delBtn._armTimer = 0;
                                return GLib.SOURCE_REMOVE;
                            });
                        return;
                    }
                    if (delBtn._armTimer) {
                        GLib.source_remove(delBtn._armTimer);
                        delBtn._armTimer = 0;
                    }
                    this._ext.send('preset-delete', { Name: name });
                });
                const connectDestroy = () => {
                    if (delBtn._armTimer) {
                        GLib.source_remove(delBtn._armTimer);
                        delBtn._armTimer = 0;
                    }
                };
                delBtn.connect('destroy', connectDestroy);

                // Rename: swaps the apply button for an St.Entry; Enter commits.
                const renBtn = new St.Button({
                    label: '✎',
                    can_focus: true,
                    style_class: 'z13-btn z13-mini',
                });
                renBtn.connect('clicked', () => {
                    if (row.get_children().includes(renEntry))
                        return; // already editing
                    const idx = row.get_children().indexOf(applyBtn);
                    applyBtn.hide();
                    row.insert_child_below(renEntry, renBtn);
                    renEntry.text = name;
                    renEntry.grab_key_focus();
                });
                const renEntry = new St.Entry({
                    can_focus: true,
                    x_expand: true,
                    style_class: 'z13-entry',
                    hint_text: name,
                });
                renEntry.clutter_text.connect('activate', () => {
                    const newName = renEntry.text.trim();
                    if (newName && newName !== name)
                        this._ext.send('preset-rename', { Name: name, Set: newName });
                    else
                        this._ext.refreshState(); // rebuilds rows, restores button
                });

                row.add_child(applyBtn);
                row.add_child(renEntry);
                renEntry.hide();
                row.add_child(acBtn);
                row.add_child(batBtn);
                row.add_child(delBtn);
                this._presetBox.add_child(row);
                this._presetRows.set(name, { applyBtn, acBtn, batBtn, delBtn });
            }
        }

        for (const [name, { applyBtn, acBtn, batBtn, delBtn }] of this._presetRows ?? []) {
            applyBtn.remove_style_pseudo_class('active');
            if (state.active_preset === name)
                applyBtn.add_style_pseudo_class('active');
            acBtn.remove_style_pseudo_class('active');
            if (pol?.ac_preset === name)
                acBtn.add_style_pseudo_class('active');
            batBtn.remove_style_pseudo_class('active');
            if (pol?.battery_preset === name)
                batBtn.add_style_pseudo_class('active');
            // Assigned presets cannot be deleted (daemon policy).
            delBtn.reactive = pol?.ac_preset !== name && pol?.battery_preset !== name;
            delBtn.opacity = delBtn.reactive ? 255 : 96;
        }
    }

    _sendLighting(fields) {
        const s = this._ext.state?.lighting ?? {};
        this._ext.send('apply', {
            mode: fields.mode ?? s.mode,
            color: fields.color ?? s.color,
            color2: fields.color2 ?? s.color2,
            speed: fields.speed ?? s.speed,
            brightness: fields.brightness ?? s.brightness,
        });
    }

    // ── state → UI ───────────────────────────────────────────────────

    setOffline() {
        this._offline.show();
        this._label.text = '✕';
    }

    update(state) {
        this._offline.hide();
        this._label.text = '';

        const t = state.telemetry;
        const caps = state.capabilities ?? {};
        this._profileGroup.setActive(state.profile);

        const hasFan = !!caps.fan_curve;
        this._fanSection.visible = hasFan;
        this._fanGroup.actor.visible = hasFan;
        if (hasFan && state.fan_curve) {
            const locked = !!state.fan_safety_active;
            this._fanSafety.text = locked
                ? 'SICHERHEIT: hohe TDP-Kurve übersteuert die Lüfterwahl'
                : '';
            this._fanSafety.visible = locked;
            for (const btn of this._fanGroup.actor.get_children())
                btn.reactive = !locked;

            if (state.fan_curve_active) {
                const pts = (state.fan_curve.points ?? [])
                    .map(p => `${p.temp}:${p.pwm}`).join(',');
                this._fanGroup.setActive(
                    Object.keys(FAN_CURVES).find(k => FAN_CURVES[k] === pts) ?? '');
            } else {
                this._fanGroup.setActive('auto');
            }
        }

        const hasTdp = !!caps.tdp;
        this._tdpSection.visible = hasTdp;
        this._tdpGroup.actor.visible = hasTdp;
        this._tdpResetBtn.visible = hasTdp;
        if (hasTdp && state.tdp_active && state.tdp)
            this._tdpGroup.setActive(state.tdp.pl1_spl);

        // CPU boost (requires cpu_power state from the daemon)
        const hasCpu = !!state.cpu_power;
        this._boostSection.visible = hasCpu;
        this._boostGroup.actor.visible = hasCpu;
        if (hasCpu)
            this._boostGroup.setActive(state.cpu_power.boost);

        // Undervolt (requires ryzen_smu)
        const hasUv = !!state.undervolt_available;
        this._uvSection.visible = hasUv;
        this._uvGroup.actor.visible = hasUv;
        this._uvResetBtn.visible = hasUv;
        if (hasUv)
            this._uvGroup.setActive(state.undervolt?.cpu_co ?? 0);

        const hasLight = !!(state.device_presence &&
            Object.values(state.device_presence).some(Boolean));
        this._lightSection.visible = hasLight;
        this._lightBox.visible = hasLight;
        if (hasLight) {
            const lit = state.lighting ?? {};
            const activeMode = lit.enabled ? lit.mode : 'off';
            this._modeGroup.setActive(activeMode);

            // Mode-dependent sub-sections (z13gui-plus modeVisMap).
            const vis = MODE_VIS[activeMode] ?? MODE_VIS.static;
            this._colorRow.visible = vis.color1;
            this._color2Row.visible = activeMode === 'breathe';
            this._speedRow.visible = vis.speed;
            this._brightnessRow.visible = activeMode !== 'off';

            if (lit.color)
                this._colorGroup.setActive(lit.color.toLowerCase());
            if (lit.color2)
                this._color2Group.setActive(lit.color2.toLowerCase());
            this._speedGroup.setActive(lit.speed);
            this._brightnessGroup.setActive(lit.brightness || 3);
        }

        const hasBatt = !!caps.battery_limit;
        this._battSection.visible = hasBatt;
        this._battGroup.actor.visible = hasBatt;
        if (hasBatt)
            this._battGroup.setActive(state.battery_limit || 100);

        // System: refresh rate / panel overdrive / boot sound
        this._refreshGroup.setActive(state.refresh_rate || 0);
        const hasOd = !!caps.panel_overdrive;
        this._odBtn.visible = hasOd;
        if (hasOd)
            setToggle(this._odBtn, state.panel_overdrive > 0);
        const hasBoot = !!caps.boot_sound;
        this._bootBtn.visible = hasBoot;
        if (hasBoot)
            setToggle(this._bootBtn, state.boot_sound > 0);

        this._updatePresets(state);

        // Thermal status pill + context (z13gui-plus thresholds).
        const maxTemp = Math.max(t?.cpu_temp ?? 0, t?.gpu_temp ?? 0);
        let status = 'NORMAL', styleClass = 'z13-pill';
        if (maxTemp >= THERMAL_HOT_C) {
            status = 'HOT';
            styleClass += ' z13-danger';
        } else if (maxTemp >= THERMAL_WARN_C) {
            status = 'WARM';
            styleClass += ' z13-warn';
        }
        this._statusPill.text = maxTemp > 0 ? status : '–';
        this._statusPill.style_class = styleClass;

        const ctx = [];
        if (state.profile)
            ctx.push(state.profile.toUpperCase());
        if (state.power_source)
            ctx.push(state.power_source === 'ac' ? 'AC' : 'BATTERIE');
        if (state.tdp_active && state.tdp?.pl1_spl > 0)
            ctx.push(`PL1 ${state.tdp.pl1_spl}W`);
        this._statusContext.text = ctx.join(' · ');

        for (const [key, { value, unit }] of this._telemLabels) {
            let v = t?.[key];
            if (key === 'cpu_temp' && v == null)
                v = state.temperature;
            if (key === 'cpu_fan_rpm' && v == null)
                v = state.fan_rpm;
            value.text = v == null ? '–' : `${v}${unit}`;
        }
    }
});
