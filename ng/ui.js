// ng/ui.js — panel menu for Z13 Control NG.
//
// Ported from wabibito/z13-control v0.1.3 extension.js
// (Copyright 2026 NA Research, Apache-2.0 — see ATTRIBUTION.md).
// Sections are ported progressively; widget constants (modes, speeds,
// colors, TDP/charge presets) mirror the upstream values where the
// z13ctl-plus daemon supports them:
//   - TDP range per internal/cli/tdp.go: 5–75 W (PL1 safe) / 93 W forced
//   - battery limit per server.go: 40–100 %
//   - lighting brightness 0–3, modes/speeds per Aura protocol
//
// The UI consumes normalized models (ng/model.js) and emits intent names
// (ng/intents.js); it never touches the socket or wire formats.

import GObject from 'gi://GObject';
import St from 'gi://St';

import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { Slider } from 'resource:///org/gnome/shell/ui/slider.js';

import { PROFILES } from './model.js';

const PROFILE_ICONS = {
    quiet: 'power-profile-power-saver-symbolic',
    balanced: 'power-profile-balanced-symbolic',
    performance: 'power-profile-performance-symbolic',
};

// Upstream TDP presets ([pl1, pl2, pl3]); 'Max' resets to firmware defaults.
const TDP_PRESETS = [
    ['Eco', [35, 45, 55]],
    ['Balanced', [55, 70, 80]],
    ['High', [70, 86, 90]],
    ['Max', null],
];
const TDP_MIN = 5;
const TDP_SAFE_PL1 = 75;   // beyond this the daemon demands force=true
const TDP_MAX = 93;

const MODES = ['static', 'breathe', 'cycle', 'rainbow', 'strobe'];
const SPEEDS = ['slow', 'normal', 'fast'];
const COLORS = ['ff0030', 'ff0000', 'ff6000', 'ffd000', '00ff00', '00ffff',
    '0080ff', '0000ff', '8000ff', 'ff00ff', 'ffffff'];
const BRIGHTNESS_LABELS = ['Off', 'Low', 'Medium', 'High'];
const ZONES = [
    ['keyboard', 'Keyboard', 'input-keyboard-symbolic'],
    ['lightbar', 'Lightbar', 'display-brightness-symbolic'],
];
const CHARGE_PRESETS = [60, 80, 100];
const BATTERY_MIN = 40;
const BATTERY_MAX = 100;
const UNDVOLT_MIN = -40; // per internal/cli/undervolt.go UVMinCPU (0 = stock)

const FAN_PRESETS = [
    ['auto', 'Auto (firmware)', 'system-run-symbolic'],
    ['balanced', 'Balanced', 'power-profile-balanced-symbolic'],
    ['turbo', 'Turbo', 'power-profile-performance-symbolic'],
];

export const Z13Indicator = GObject.registerClass(
class Z13Indicator extends PanelMenu.Button {
    _init({ sendIntent }) {
        super._init(0.0, 'Z13 Control NG');
        this._sendIntent = sendIntent;

        this._icon = new St.Icon({
            icon_name: 'power-profile-balanced-symbolic',
            style_class: 'system-status-icon',
        });
        this.add_child(this._icon);

        this._status = new St.Label({ text: 'Z13 NG — offline' });
        this.menu.addMenuItem(new PopupMenu.PopupMenuItem(this._status.text, { reactive: false, style_class: 'z13ng-status' }));
        this._statusItem = this.menu.firstMenuItem;

        this._buildProfileSection();
        this._buildTDPSection();
        this._buildFanSection();
        this._buildCPUSection();
        this._buildUndervoltSection();
        this._buildLightingSection();
        this._buildBatterySection();
        this._buildTelemetrySection();
    }

    // --- Profile -------------------------------------------------------------
    _buildProfileSection() {
        this._profileItem = this._submenu('Profile', 'power-profile-symbolic');
        this._profileButtons = new Map();
        for (const name of PROFILES) {
            const item = this._profileItem.menu.addAction(_(name),
                () => this._sendIntent('SetProfile', [name]));
            this._profileButtons.set(name, item);
        }
        this.menu.addMenuItem(this._profileItem);
    }

    // --- TDP ------------------------------------------------------------------
    _buildTDPSection() {
        this._tdpItem = this._submenu('Power limits (TDP)', 'speedometer-symbolic');

        for (const [label, values] of TDP_PRESETS) {
            this._tdpItem.menu.addAction(label, () => {
                if (values === null)
                    this._sendIntent('ResetTdp', []);
                else
                    this._sendIntent('SetTdp', [values]);
            });
        }
        this._tdpItem.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Sliders per limit: sustained PL1, short boost PL2, fast boost PL3.
        this._tdpSliders = {};
        for (const [key, label, max] of [
            ['pl1', 'Sustained (PL1)', TDP_SAFE_PL1],
            ['pl2', 'Boost (PL2)', TDP_MAX],
            ['pl3', 'Fast boost (PL3)', TDP_MAX],
        ]) {
            this._tdpSliders[key] = this._sliderRow(this._tdpItem.menu, label,
                TDP_MIN, max, v => `${v} W`, v => this._commitTDP(key, Math.round(v)));
        }

        this.menu.addMenuItem(this._tdpItem);
    }

    _commitTDP(changedKey, value) {
        const cur = this._model?.tdp?.values ?? {};
        const next = {
            pl1: changedKey === 'pl1' ? value : (cur.pl1SPL ?? TDP_SAFE_PL1),
            pl2: changedKey === 'pl2' ? value : (cur.pl2SPPT ?? 70),
            pl3: changedKey === 'pl3' ? value : (cur.fppt ?? 80),
        };
        // PL1 above the safe ceiling needs the daemon's force flag.
        this._sendIntent('SetTdp', [[next.pl1, next.pl2, next.pl3], next.pl1 > TDP_SAFE_PL1]);
    }

    // --- Fan --------------------------------------------------------------------
    _buildFanSection() {
        this._fanItem = this._submenu('Fan', 'fan-symbolic');
        for (const [key, label, icon] of FAN_PRESETS) {
            const item = this._fanItem.menu.addAction(_(label),
                () => this._sendIntent('SetFanPreset', [key]));
            item.setIcon(icon);
        }
        this._fanSafety = new St.Label({
            text: '', style_class: 'z13ng-warning',
            visible: false,
        });
        this.menu.addMenuItem(this._fanItem);
    }

    // --- CPU policy (amd-pstate: EPP, boost, minimum frequency) --------------
    _buildCPUSection() {
        this._cpuItem = this._submenu('CPU policy', 'utilities-system-monitor-symbolic');

        // EPP choices come from state.cpu_power.epp_choices at runtime;
        // these are only fallback labels for common values.
        this._eppItem = this._submenu('Energy preference', 'energy-symbolic');
        this._eppButtons = new Map();
        this._cpuItem.menu.addMenuItem(this._eppItem);

        this._cpuBoost = new PopupMenu.PopupSwitchMenuItem(_('CPU boost'), true);
        this._cpuBoost.connect('toggled', (_item, on) =>
            this._sendIntent('SetCpuBoost', [on]));
        this._cpuItem.menu.addMenuItem(this._cpuBoost);

        this._cpuMinSlider = this._sliderRow(this._cpuItem.menu,
            'Minimum frequency', 0, 1, v => `${Math.round(v * 100)}%`,
            v => this._commitCPUMin(v));
        this.menu.addMenuItem(this._cpuItem);
    }

    _commitCPUMin(fraction) {
        const cpu = this._model?.cpuPower;
        if (!cpu || !cpu.maxLimitKHz)
            return;
        // The daemon expects kHz between min_limit_khz and max_limit_khz;
        // 0 clears the floor (leave it to the governor).
        const khz = fraction < 0.01
            ? 0
            : Math.round(cpu.minLimitKHz + fraction * (cpu.maxLimitKHz - cpu.minLimitKHz));
        this._sendIntent('SetCpuMin', [khz]);
    }

    // --- Undervolt (AMD Curve Optimizer, gated on undervolt_available) -----
    _buildUndervoltSection() {
        this._uvItem = this._submenu('Undervolt', 'battery-good-symbolic');
        this._uvSlider = this._sliderRow(this._uvItem.menu,
            'CPU offset', UNDVOLT_MIN, 0, v => `${Math.round(v)} mV`,
            v => this._sendIntent('SetUndervolt', [Math.round(v)]));
        this._uvItem.menu.addAction(_('Reset to stock'),
            () => this._sendIntent('ResetUndervolt', []));
        this.menu.addMenuItem(this._uvItem);
    }

    // --- Lighting -----------------------------------------------------------------
    _buildLightingSection() {
        this._lightingItem = this._submenu('Lighting', 'keyboard-brightness-symbolic');

        // Zone enable toggles — only zones the machine actually has.
        this._zoneToggles = new Map();
        for (const [zone, label, icon] of ZONES) {
            const item = new PopupMenu.PopupSwitchMenuItem(_(label), false);
            item.setIcon(icon);
            item.connect('toggled', (_item, on) => {
                const cfg = this._model?.lighting?.zones?.[zone]
                    ?? { mode: 'static', color: 'ffffff', color2: 'ffffff', speed: 'normal', brightness: 1 };
                this._sendIntent('SetZoneEnabled', [zone, on, { ...cfg, enabled: on }]);
            });
            this._zoneToggles.set(zone, item);
            this._lightingItem.menu.addMenuItem(item);
        }
        this._lightingItem.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Mode / speed pickers + brightness slider apply to all zones (per
        // zone refinement can follow once tested against real hardware).
        this._modeItem = this._submenu('Mode', 'emblem-system-symbolic');
        this._modeButtons = new Map();
        for (const mode of MODES) {
            const item = this._modeItem.menu.addAction(_(mode),
                () => this._applyLighting({ mode }));
            this._modeButtons.set(mode, item);
        }
        this._lightingItem.menu.addMenuItem(this._modeItem);

        this._speedItem = this._submenu('Speed', 'speedometer-symbolic');
        for (const speed of SPEEDS) {
            this._speedItem.menu.addAction(_(speed), () => this._applyLighting({ speed }));
        }
        this._lightingItem.menu.addMenuItem(this._speedItem);

        this._brightnessSlider = this._sliderRow(this._lightingItem.menu,
            'Brightness', 0, 3, v => _(BRIGHTNESS_LABELS[v] ?? v),
            v => this._sendIntent('SetBrightness', ['all', Math.round(v)]));

        this._lightingItem.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._colorsItem = this._submenu('Color', 'color-picker-symbolic');
        for (const color of COLORS) {
            const item = this._colorsItem.menu.addAction(`#${color}`,
                () => this._applyLighting({ color, color2: color }));
            item.setIcon(new St.Icon({ style: `background-color: #${color};` }));
        }
        this._lightingItem.menu.addMenuItem(this._colorsItem);

        this.menu.addMenuItem(this._lightingItem);
    }

    _applyLighting(patch) {
        const base = this._model?.lighting?.base
            ?? { mode: 'static', color: 'ffffff', color2: 'ffffff', speed: 'normal', brightness: 1 };
        this._sendIntent('SetLighting', ['all', { ...base, ...patch, enabled: true }]);
    }

    // --- Battery --------------------------------------------------------------
    _buildBatterySection() {
        this._batteryItem = this._submenu('Charge limit', 'battery-symbolic');
        for (const pct of CHARGE_PRESETS) {
            this._batteryItem.menu.addAction(`${pct}%`,
                () => this._sendIntent('SetBatteryLimit', [pct]));
        }
        this._batteryItem.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._batterySlider = this._sliderRow(this._batteryItem.menu,
            'Charge limit', BATTERY_MIN, BATTERY_MAX, v => `${Math.round(v)}%`,
            v => this._sendIntent('SetBatteryLimit', [Math.round(v)]));
        this.menu.addMenuItem(this._batteryItem);
    }

    // --- Telemetry --------------------------------------------------------------
    _buildTelemetrySection() {
        this._telemetry = new St.Label({ text: '—', style_class: 'z13ng-telemetry' });
        this.menu.addMenuItem(new PopupMenu.PopupMenuItem('', { reactive: false }));
        this.menu.lastMenuItem.add_child(this._telemetry);
    }

    // --- helpers -----------------------------------------------------------------

    _submenu(label, icon) {
        const item = new PopupMenu.PopupSubMenuMenuItem(_(label), true);
        if (icon)
            item.setIcon(icon);
        return item;
    }

    _sliderRow(menu, label, min, max, fmt, onCommit) {
        const row = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        const text = new St.Label({ text: _(label), y_align: St.Align.END });
        const value = new St.Label({ text: '—', y_align: St.Align.END });
        const slider = new Slider((min + max) / 2 / max);
        slider.connect('notify::value', () => {
            const v = min + slider.value * (max - min);
            value.text = fmt(v);
        });
        slider.connect('drag-end', () => {
            const v = min + slider.value * (max - min);
            onCommit(v);
        });
        row.add_child(text);
        row.add_child(slider, { expand: true });
        row.add_child(value);
        menu.addMenuItem(row);
        return { row, slider, value, min, max };
    }

    _setSlider({ slider, min, max }, v) {
        if (v == null || Number.isNaN(v))
            return;
        slider.value = (v - min) / (max - min);
    }

    /** Model arrived (daemon up). */
    update(model) {
        this._model = model;
        const f = model.features;

        this._statusItem.label.text = `Z13 NG · ${model.profile ?? '—'}`
            + (model.powerSource ? ` · ${model.powerSource}` : '');
        if (model.profile && PROFILE_ICONS[model.profile])
            this._icon.icon_name = PROFILE_ICONS[model.profile];

        // Profile
        this._profileItem.visible = f.profile;
        for (const [name, item] of this._profileButtons)
            item.setOrnament(name === model.profile
                ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE);

        // TDP
        this._tdpItem.visible = f.tdp;
        if (f.tdp && model.tdp?.values) {
            const v = model.tdp.values;
            this._setSlider(this._tdpSliders.pl1, v.pl1SPL);
            this._setSlider(this._tdpSliders.pl2, v.pl2SPPT);
            this._setSlider(this._tdpSliders.pl3, v.fppt);
        }

        // Fan
        this._fanItem.visible = f.fanCurve;
        this._fanSafety.visible = f.fanCurve && model.fanCurve?.safetyActive === true;
        this._fanSafety.text = model.fanCurve?.safetyActive
            ? _('Safety curve active (high power limits)') : '';

        // CPU policy (whole section needs the cpu_power control)
        this._cpuItem.visible = f.cpuPower;
        if (f.cpuPower && model.cpuPower) {
            const cpu = model.cpuPower;
            // Rebuild the EPP choices when the daemon's list changes.
            const choicesKey = cpu.eppChoices.join(',');
            if (choicesKey !== this._eppKey) {
                this._eppKey = choicesKey;
                this._eppItem.menu.removeAll();
                this._eppButtons.clear();
                for (const choice of (cpu.eppChoices.length ? cpu.eppChoices : [cpu.epp].filter(Boolean))) {
                    const item = this._eppItem.menu.addAction(_(choice),
                        () => this._sendIntent('SetCpuEPP', [choice]));
                    this._eppButtons.set(choice, item);
                }
            }
            for (const [choice, item] of this._eppButtons)
                item.setOrnament(choice === cpu.epp
                    ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE);
            if (this._cpuBoost.state !== cpu.boost)
                this._cpuBoost.setToggleState(cpu.boost);
            const minFrac = cpu.maxLimitKHz
                ? (cpu.minFrequencyKHz - cpu.minLimitKHz) / (cpu.maxLimitKHz - cpu.minLimitKHz)
                : 0;
            this._setSlider(this._cpuMinSlider, Math.max(0, Math.min(1, minFrac)) * this._cpuMinSlider.max);
        }

        // Undervolt (hidden unless ryzen_smu reports Curve Optimizer support)
        this._uvItem.visible = f.undervolt;
        if (f.undervolt && model.undervolt)
            this._setSlider(this._uvSlider, model.undervolt.cpuCO);

        // Lighting: show only existing zones; hide everything without HID devices.
        const anyZone = f.lightingKeyboard || f.lightingLightbar;
        this._lightingItem.visible = anyZone;
        this._zoneToggles.get('keyboard').visible = f.lightingKeyboard;
        this._zoneToggles.get('lightbar').visible = f.lightingLightbar;
        if (anyZone && model.lighting) {
            const kb = this._zoneToggles.get('keyboard');
            const lb = this._zoneToggles.get('lightbar');
            if (f.lightingKeyboard && kb.state !== model.lighting.zones.keyboard.enabled)
                kb.setToggleState(model.lighting.zones.keyboard.enabled);
            if (f.lightingLightbar && lb.state !== model.lighting.zones.lightbar.enabled)
                lb.setToggleState(model.lighting.zones.lightbar.enabled);
            for (const [mode, item] of this._modeButtons)
                item.setOrnament(mode === model.lighting.base.mode
                    ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE);
            this._setSlider(this._brightnessSlider, model.lighting.base.brightness);
        }

        // Battery charge limit
        this._batteryItem.visible = f.batteryLimit;
        if (f.batteryLimit)
            this._setSlider(this._batterySlider, model.batteryLimit);

        // Telemetry headline
        const t = model.telemetry;
        const parts = [];
        if (t.cpuTemp != null) parts.push(`CPU ${t.cpuTemp}°C`);
        if (t.gpuTemp != null) parts.push(`GPU ${t.gpuTemp}°C`);
        if (t.fansAvailable && t.cpuFanRPM != null) parts.push(`Fan ${t.cpuFanRPM} rpm`);
        if (t.cpuUtil != null) parts.push(`Load ${t.cpuUtil}%`);
        if (t.battery)
            parts.push(`Batt ${t.battery.percent ?? '—'}%${t.battery.charging ? ' ⚡' : ''}`);
        this._telemetry.text = parts.length ? parts.join(' · ') : '—';
    }

    /** Daemon unreachable: dim everything, no fake values. */
    setOffline() {
        this._model = null;
        this._icon.icon_name = 'network-wired-offline-symbolic';
        this._statusItem.label.text = 'Z13 NG — offline (z13ctl-plus daemon not reachable)';
        this._telemetry.text = '—';
        for (const item of this._profileButtons.values())
            item.setOrnament(PopupMenu.Ornament.NONE);
    }
});
