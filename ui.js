// ui.js — Z13 Control indicator for the GNOME Shell top bar.
//
// Verified against GNOME Shell 50 (gitlab.gnome.org/GNOME/gnome-shell, js/ui):
//   - PanelMenu.Button._init(menuAlignment, nameText [, dontCreateMenu])
//     provides the panel button AND this.menu (a PopupMenu.PopupMenu)
//   - PopupMenuBase.box is an St.BoxLayout — arbitrary widgets allowed
//   - St.Widget.add/remove_style_pseudo_class
//   - St.BoxLayout {vertical}, St.Button, St.Label, St.ScrollView
//     (there is no St.HBox/VBox, no St.Slider, no St.Switch)
//
// Mirrors z13gui-plus features: profile, fan mode, TDP, battery limit,
// lighting (mode/colors/speed/brightness), telemetry overview.
// Controls are shown only for capabilities the daemon reports.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

// ── z13gui-plus feature constants ────────────────────────────────────

const PROFILES = ['quiet', 'balanced', 'performance'];
const FAN_PRESETS = ['auto', 'balanced', 'turbo'];
const BATTERY_PRESETS = [100, 80, 60];
const TDP_PRESETS = [45, 60, 70, 80, 90]; // watts, simple mode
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

        this._label = new St.Label({
            text: 'Z13',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._label);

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
            w => send('tdp', { Set: String(w) }));
        content.add_child(this._tdpGroup.actor);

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

        // Color presets (color1; color2 only used by breathe — skipped in panel UI)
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

        this._speedRow = new St.BoxLayout({ vertical: true, style_class: 'z13-col' });
        this._speedGroup = makeButtonGroup(
            SPEEDS.map(s => ({
                value: s,
                label: { slow: 'Langsam', normal: 'Normal', fast: 'Schnell' }[s],
            })),
            v => apply({ speed: v }));
        this._speedRow.add_child(this._speedGroup.actor);
        this._lightBox.add_child(this._speedRow);

        this._brightnessGroup = makeButtonGroup(
            BRIGHTNESS.map(n => ({
                value: n,
                label: { 1: 'Niedrig', 2: 'Mittel', 3: 'Hoch' }[n],
            })),
            v => apply({ brightness: v }));
        this._lightBox.add_child(this._brightnessGroup.actor);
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

        // Scrollable menu content.
        const scroll = new St.ScrollView({
            style_class: 'z13-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
        });
        scroll.add_child(content);
        this.menu.box.add_child(scroll);

        // Refresh whenever the menu opens.
        this.menu.connect('open-state-changed', (menu, open) => {
            if (open)
                this._ext.refreshState();
        });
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
        this._label.text = 'Z13 ✕';
    }

    update(state) {
        this._offline.hide();
        this._label.text = 'Z13';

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
        if (hasTdp && state.tdp_active && state.tdp)
            this._tdpGroup.setActive(state.tdp.pl1_spl);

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
            this._speedRow.visible = vis.speed;

            if (lit.color)
                this._colorGroup.setActive(lit.color.toLowerCase());
            this._speedGroup.setActive(lit.speed);
            this._brightnessGroup.setActive(lit.brightness || 3);
        }

        const hasBatt = !!caps.battery_limit;
        this._battSection.visible = hasBatt;
        this._battGroup.actor.visible = hasBatt;
        if (hasBatt)
            this._battGroup.setActive(state.battery_limit || 100);

        const t = state.telemetry;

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
