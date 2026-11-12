// ng/indicator.js — the ported panel menu.
//
// Ported from wabibito/z13-control v0.1.3 extension.js Z13Indicator
// (Copyright 2026 NA Research, Apache License 2.0 — see ATTRIBUTION.md).
//
// What changed relative to upstream (see docs/NG-PORT.md inventory):
//  - the D-Bus daemon layer is gone: state arrives via update(model) from
//    ng/backend.js (normalized z13ctl-plus state), actions leave as
//    this._sendIntent(name, args) (ng/intents.js);
//  - the overview data layer reads the z13ctl-plus telemetry model
//    (ng/overview.js), not the old daemon's per-device sensor lists;
//  - sections without a z13ctl-plus backend are not built at all:
//    GPU mode, per-zone lighting automation, alerts, flicker fix,
//    power saving, touchpad-with-mouse, GPU apps card, the app footer;
//  - Desktop functions stay on desktop interfaces: sleep (GSettings via
//    SleepSettings) and the internal panel's refresh rate (Mutter
//    DisplayConfig) are ported from upstream unchanged;
//  - errors from actions are surfaced to the user (Main.notifyError),
//    not only logged.
//
// The upstream _syncing pattern is kept: programmatic UI updates set
// _syncing so they can never re-trigger write actions.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {
    SliderItem, Chips, ChipsItem, SwatchesItem, Ring, Tile,
    IconPicker, FanCurveArea, LightPreview, heading, grid, plain,
    fanIcon, title, fmt, has, mhzText,
} from './widgets.js';
import { DEFAULT_LAYOUT, drawable, readTile, tileCaption,
    tileIcon, npuPresent, tempLevel, TEMP_MAX, POWER_MAX } from './overview.js';
import { SleepSettings, sleepLabel, sleepChoices, SLEEP_SOURCES,
    BLANK_CHOICES, SLEEP_CHOICES } from './sleep.js';

const PROFILE_ICONS = {
    quiet: 'power-profile-power-saver-symbolic',
    balanced: 'power-profile-balanced-symbolic',
    performance: 'power-profile-performance-symbolic',
};
const MODES = ['static', 'breathe', 'cycle', 'rainbow', 'strobe'];
const SPEEDS = ['slow', 'normal', 'fast'];
const BRIGHTNESS = ['Off', 'Low', 'Medium', 'High'];
const ZONE_ICONS = {keyboard: 'input-keyboard-symbolic', lightbar: 'display-brightness-symbolic'};
const TDP_PRESETS = [
    ['Eco', [35, 45, 55], 'power-profile-power-saver-symbolic'],
    ['Balanced', [55, 70, 80], 'power-profile-balanced-symbolic'],
    ['High', [70, 86, 90], 'power-profile-performance-symbolic'],
];
const TDP_MIN = 5, TDP_MAX = 93, TDP_SAFE_PL1 = 75; // internal/cli/tdp.go
const CHARGE_PRESETS = [60, 80, 100];
const BATTERY_MIN = 40, BATTERY_MAX = 100;          // daemon validation
const EPP_TITLES = {'default': 'Default', performance: 'Performance',
    balance_performance: 'Balanced perf', balance_power: 'Balanced power', power: 'Power saver'};
const CPU_STEP_MHZ = 100;

export const Z13Indicator = GObject.registerClass(
class Z13Indicator extends PanelMenu.Button {
    /** @param {object} api { sendIntent(name,args), onMenuOpen(open) } */
    _init(api) {
        super._init(0.5, 'z13gui-plus-gnome');
        this._api = api;
        this._state = null;      // normalized model (ng/model.js)
        this._online = false;
        this._syncing = false;
        this._tileKeys = null;
        this._tiles = new Map();
        this._cancellable = new Gio.Cancellable(); // display-config reads

        const box = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        // ROG logo in the panel (like the old extension): the label only
        // carries the offline ✕ marker.
        const iconFile = Gio.File.new_for_path(
            `${api.extensionPath}/assets/rog-${St.Settings.get().color_scheme === St.SystemColorScheme.PREFER_LIGHT ? 'black' : 'white'}.png`);
        this._logo = new St.Icon({
            gicon: new Gio.FileIcon({file: iconFile}),
            style_class: 'z13-logo',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._panelLabel = new St.Label({text: '', y_align: Clutter.ActorAlign.CENTER,
            visible: false, style_class: 'z13-panel-label'});
        box.add_child(this._logo);
        box.add_child(this._panelLabel);
        this.add_child(box);
        this._settingsId = St.Settings.get().connect('notify::color-scheme', () => {
            this._logo.gicon = new Gio.FileIcon({file: Gio.File.new_for_path(
                `${api.extensionPath}/assets/rog-${St.Settings.get().color_scheme === St.SystemColorScheme.PREFER_LIGHT ? 'black' : 'white'}.png`)});
        });

        this._buildMenu();
        this._render();

        // Menu open/closed: the backend raises its telemetry poll rate.
        this.menu.connect('open-state-changed', (_m, open) => {
            this._api.onMenuOpen?.(open);
            if (open)
                this._fitReadout();
        });
        this.connect('destroy', () => this._onDestroy());
    }

    // ------------------------------------------------------------ menu

    _buildMenu() {
        const m = this.menu;
        m.box.add_style_class_name('z13-menu');

        // Live readout: temperature dials, then the Overview's tiles.
        this._statsItem = new PopupMenu.PopupBaseMenuItem({activate: false, can_focus: false});
        this._statsItem.track_hover = false;
        const stats = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'z13-stats', x_expand: true});

        const hero = new St.BoxLayout({style_class: 'z13-hero', x_expand: true});
        this._rings = {};
        for (const [key, caption] of [['cpu', 'CPU'], ['apu', 'PWR'], ['gpu', 'GPU']]) {
            const r = new Ring();
            r.caption.text = caption;
            r.add_style_class_name('z13-ring-small');
            hero.add_child(r);
            this._rings[key] = r;
        }
        const heroText = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'z13-hero-text', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._statsTitle = new St.Label({text: 'z13gui-plus-gnome', style_class: 'z13-stats-title'});
        const pillRow = new St.BoxLayout({style_class: 'z13-pill-row'});
        this._profilePill = new St.BoxLayout({style_class: 'z13-pill'});
        this._profilePillIcon = new St.Icon({icon_name: PROFILE_ICONS.balanced,
            style_class: 'z13-pill-icon', y_align: Clutter.ActorAlign.CENTER});
        this._profilePillLabel = new St.Label({style_class: 'z13-pill-label',
            y_align: Clutter.ActorAlign.CENTER});
        this._profilePill.add_child(this._profilePillIcon);
        this._profilePill.add_child(this._profilePillLabel);
        pillRow.add_child(this._profilePill);
        this._statsPower = new St.Label({style_class: 'z13-stats-line'});
        for (const w of [this._statsTitle, pillRow, this._statsPower])
            heroText.add_child(w);
        hero.add_child(heroText);
        stats.add_child(hero);

        const readout = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this._tileGrid = grid([], 2, 'z13-tiles');
        readout.add_child(this._tileGrid);
        this._readout = new St.ScrollView({hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true, x_expand: true});
        this._readout.set_child(readout);
        stats.add_child(this._readout);
        this._statsItem.add_child(stats);
        m.addMenuItem(this._statsItem);

        this._offlineItem = new PopupMenu.PopupMenuItem('z13ctl-plus daemon not running', {reactive: false});
        m.addMenuItem(this._offlineItem);

        this._controls = new PopupMenu.PopupMenuSection();
        m.addMenuItem(this._controls);
        const c = this._controls;

        this._profilePicker = new IconPicker(name => this._sendIntent('SetProfile', [name]));
        c.addMenuItem(this._profilePicker);
        c.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._buildPower(c);
        this._buildCpu(c);
        this._buildUndervolt(c);
        this._buildFans(c);
        this._buildLighting(c);
        this._buildBattery(c);
        this._buildAutoswitch(c);
        this._buildSleep(c);
        this._buildSystem(c);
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
                this._sendIntent('ResetTdp', []);
            else
                this._applyTdpPreset(name);
        }, {perRow: 5});
        this._tdpPresets.setChoices([...TDP_PRESETS.map(([n, , icon]) => [n, n, icon]),
            ['auto', 'Firmware', 'emblem-system-symbolic']]);
        menu.addMenuItem(this._tdpPresets);

        this._tdpSliders = ['Sustained (PL1)', 'Short boost (PL2)', 'Fast boost (PL3)'].map((label, i) => {
            const s = new SliderItem(label, TDP_MIN, TDP_MAX, 1, v => `${v} W`, () => this._commitTdp());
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
        this._eppPicker = new IconPicker(name => this._sendIntent('SetCpuEPP', [name]), {perRow: 5});
        sub.menu.addMenuItem(this._eppPicker);
        this._boostSwitch = new PopupMenu.PopupSwitchMenuItem('Turbo boost', true);
        this._boostSwitch.connect('toggled', (_i, on) => {
            if (!this._syncing)
                this._sendIntent('SetCpuBoost', [on]);
        });
        sub.menu.addMenuItem(this._boostSwitch);
        const mhz = v => `${Math.round(v)} MHz`;
        this._cpuMin = new SliderItem('Minimum clock', 400, 5200, CPU_STEP_MHZ, mhz, () => this._commitCpuMin());
        sub.menu.addMenuItem(this._cpuMin);
        sub.menu.addAction('Leave it to the firmware', () => this._sendIntent('SetCpuMin', [0]));
        parent.addMenuItem(sub);
    }

    // AMD Curve Optimizer — a z13ctl-plus capability the old daemon's UI
    // never had; gated on state.features.undervolt (ryzen_smu probe).
    _buildUndervolt(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('Undervolt', true);
        sub.icon.icon_name = 'battery-good-symbolic';
        this._uvSub = sub;
        this._uvSlider = new SliderItem('CPU offset', -40, 0, 1,
            v => `${Math.round(v)} mV`, v => this._sendIntent('SetUndervolt', [Math.round(v)]));
        sub.menu.addMenuItem(this._uvSlider);
        sub.menu.addAction('Reset to stock', () => this._sendIntent('ResetUndervolt', []));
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
        this._fanPicker = new IconPicker(name => this._sendIntent('SetFanPreset', [name]));
        this._fanPicker.setChoices([
            ['auto', 'Firmware', 'emblem-system-symbolic'],
            ['balanced', 'Balanced', 'power-profile-balanced-symbolic'],
            ['turbo', 'Turbo', 'power-profile-performance-symbolic'],
        ]);
        sub.menu.addMenuItem(this._fanPicker);
        // The daemon's safety curve overrides the user curve at high TDP;
        // upstream showed that in the status line only — here it is both.
        this._fanSafety = new PopupMenu.PopupMenuItem('', {reactive: false, can_focus: false});
        this._fanSafety.label.add_style_class_name('z13-warning');
        sub.menu.addMenuItem(this._fanSafety);
        parent.addMenuItem(sub);
    }

    _buildLighting(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('Lighting', true);
        sub.icon.icon_name = 'keyboard-brightness-symbolic';
        this._lightSub = sub;
        const menu = sub.menu;

        this._lightPreview = new LightPreview();
        menu.addMenuItem(plain(this._lightPreview));

        this._zonePicker = new IconPicker((zone, on) => {
            const cfg = this._state?.lighting?.zones?.[zone]
                ?? {mode: 'static', color: 'ffffff', color2: 'ffffff', speed: 'normal', brightness: 1};
            this._sendIntent('SetZoneEnabled', [zone, on, {...cfg, enabled: on}]);
        }, {toggle: true});
        menu.addMenuItem(this._zonePicker);

        this._brightness = new SliderItem('Brightness', 0, 3, 1,
            v => BRIGHTNESS[v] ?? v, v => this._sendIntent('SetBrightness', ['all', v]));
        menu.addMenuItem(this._brightness);

        menu.addMenuItem(heading('Effect'));
        this._modes = new ChipsItem(mode => this._setLighting({mode}));
        this._modes.setChoices(MODES.map(x => [x, title(x)]));
        menu.addMenuItem(this._modes);

        menu.addMenuItem(heading('Color'));
        this._swatches = new SwatchesItem(color => this._setLighting({color, color2: color}));
        menu.addMenuItem(this._swatches);

        menu.addMenuItem(heading('Speed'));
        this._speeds = new ChipsItem(speed => this._setLighting({speed}));
        this._speeds.setChoices(SPEEDS.map(x => [x, title(x)]));
        menu.addMenuItem(this._speeds);
        parent.addMenuItem(sub);
    }

    _buildBattery(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('Battery', true);
        sub.icon.icon_name = 'battery-good-charging-symbolic';
        this._batterySub = sub;
        this._batteryTile = new Tile('battery-good-symbolic', 'Charge', {barClass: 'tall'});
        sub.menu.addMenuItem(plain(this._batteryTile));
        this._chargePicker = new IconPicker(pct => this._sendIntent('SetBatteryLimit', [pct]));
        this._chargePicker.setChoices(CHARGE_PRESETS.map(p => [p, `${p}%`, `battery-level-${p}-symbolic`]));
        sub.menu.addMenuItem(this._chargePicker);
        this._charge = new SliderItem('Charge limit', BATTERY_MIN, BATTERY_MAX, 5,
            v => `${v}%`, v => this._sendIntent('SetBatteryLimit', [v]));
        sub.menu.addMenuItem(this._charge);
        parent.addMenuItem(sub);
    }

    _buildAutoswitch(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('Auto-switch', true);
        sub.icon.icon_name = 'ac-adapter-symbolic';
        this._autoSub = sub;
        this._autoSwitch = new PopupMenu.PopupSwitchMenuItem('Switch preset on plug / unplug', false);
        this._autoSwitch.connect('toggled', (_i, on) => {
            if (!this._syncing)
                this._setAutoswitch({enabled: on});
        });
        sub.menu.addMenuItem(this._autoSwitch);
        this._autoAc = new Chips(ac => this._setAutoswitch({ac}), true);
        this._autoBattery = new Chips(battery => this._setAutoswitch({battery}), true);
        const card = (icon, label, chips) => {
            const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
                style_class: 'z13-tile z13-card', x_expand: true});
            const row = new St.BoxLayout({style_class: 'z13-tile-row'});
            row.add_child(new St.Icon({icon_name: icon, style_class: 'z13-tile-icon',
                y_align: Clutter.ActorAlign.CENTER}));
            row.add_child(new St.Label({text: label, style_class: 'z13-tile-caption',
                y_align: Clutter.ActorAlign.CENTER}));
            box.add_child(row);
            box.add_child(chips);
            return box;
        };
        sub.menu.addMenuItem(plain(grid([card('ac-adapter-symbolic', 'Plugged in', this._autoAc),
            card('battery-symbolic', 'On battery', this._autoBattery)], 2, 'z13-cards')));
        parent.addMenuItem(sub);
    }

    _buildSleep(parent) {
        // GNOME's own settings (upstream SleepSettings, unchanged): the same
        // keys Settings > Power writes. No daemon involved.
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
        this._sleep.connect(() => this._renderSleep());
        this._renderSleep();
    }

    _buildSystem(parent) {
        const sub = new PopupMenu.PopupSubMenuMenuItem('System', true);
        sub.icon.icon_name = 'preferences-system-symbolic';
        this._toggleItems = new Map();
        // Only toggles the daemon actually has commands for; each is hidden
        // by _render() unless its capability is present.
        for (const [key, label, intent] of [['boot_sound', 'Boot sound', 'SetBootSound'],
            ['panel_overdrive', 'Panel overdrive', 'SetPanelOverdrive']]) {
            const sw = new PopupMenu.PopupSwitchMenuItem(label, false);
            sw.connect('toggled', (_i, on) => {
                if (!this._syncing)
                    this._sendIntent(intent, [on]);
            });
            sub.menu.addMenuItem(sw);
            this._toggleItems.set(key, sw);
        }
        this._systemSub = sub;

        // Refresh rate is Mutter's, not the daemon's — ported unchanged.
        this._ratesHeading = heading('Refresh rate');
        sub.menu.addMenuItem(this._ratesHeading);
        this._rates = new IconPicker(hz => this._setRefresh(hz));
        sub.menu.addMenuItem(this._rates);
        sub.menu.connect('open-state-changed', (_m, open) => {
            if (open)
                this._renderRates();
        });
        parent.addMenuItem(sub);
    }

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

    // ------------------------------------------------------------ state in

    /** Normalized model from the backend (null never passed; setOffline used). */
    update(model) {
        this._state = model;
        this._render();
    }

    setOffline() {
        this._online = false;
        this._state = null;
        this._render();
    }

    /** User-visible error from an action (backend onError / notifyError). */
    showError(text) {
        Main.notifyError('Z13 Control NG', text);
    }

    // ------------------------------------------------------------ actions

    _sendIntent(name, args) {
        // Result handling (incl. visible errors + state refresh) is the
        // extension's job: it owns the backend and its error surface.
        this._api.sendIntent(name, args);
    }

    _setLighting(change) {
        const l = this._state?.lighting;
        if (!l)
            return;
        const next = {...l.base, ...change, enabled: true};
        this._sendIntent('SetLighting', ['all', next]);
    }

    _setAutoswitch(change) {
        const cur = this._state?.powerPolicy;
        const a = {...{
            enabled: cur?.enabled ?? false,
            ac: cur?.acPreset ?? '',
            battery: cur?.batteryPreset ?? '',
        }, ...change};
        this._sendIntent('SetAutoswitch', [a.enabled, a.ac, a.battery]);
    }

    _applyTdpPreset(name) {
        const vals = TDP_PRESETS.find(([n]) => n === name)?.[1];
        if (!vals)
            return;
        this._sendIntent('SetTdp', [vals, vals[0] > TDP_SAFE_PL1]);
    }

    _orderTdp(i) {
        const v = this._tdpSliders.map(s => s.value);
        for (let j = 0; j < 3; j++) {
            if ((j < i && v[j] > v[i]) || (j > i && v[j] < v[i]))
                this._tdpSliders[j].setValue(v[i]);
        }
        this._syncTdpWarning(this._tdpSliders[0].value);
    }

    _commitTdp() {
        const v = this._tdpSliders.map(s => Math.round(s.value));
        this._sendIntent('SetTdp', [v, v[0] > TDP_SAFE_PL1]);
    }

    _syncTdpWarning(pl1) {
        this._tdpWarning.visible = pl1 > TDP_SAFE_PL1;
        this._tdpWarning.label.text =
            `Above ${TDP_SAFE_PL1} W sustained forces the request past the\nsafe ceiling and raises the fan floor`;
    }

    _commitCpuMin() {
        const cpu = this._state?.cpuPower;
        if (!cpu)
            return;
        const khz = Math.round(this._cpuMin.value * 1000) * 1000;
        this._sendIntent('SetCpuMin', [khz]);
    }

    // ---- panel refresh rate (org.gnome.Mutter.DisplayConfig) — upstream port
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
                        this.showError(`Could not switch to ${hz} Hz: ${error.message ?? error}`);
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

    // ------------------------------------------------------------ rendering

    _render() {
        const s = this._state;
        const online = s !== null;
        this._online = online;
        this._offlineItem.visible = !online;
        this._controls.actor.visible = online;
        for (const r of Object.values(this._rings))
            r.visible = online;
        this._profilePill.visible = this._statsPower.visible = online;
        this._syncLayout();
        if (!online) {
            this._panelLabel.text = '✕';
            this._panelLabel.visible = true;
            this._panelLabel.remove_style_class_name('hot');
            return;
        }

        this._syncing = true;
        try {
            const f = s.features;
            this._profilePillIcon.icon_name = PROFILE_ICONS[s.profile] ?? PROFILE_ICONS.balanced;
            this._profilePillLabel.text = s.profile ? title(s.profile) : '—';
            this._profilePicker.visible = f.profile;
            this._profilePicker.setChoices(Object.keys(PROFILE_ICONS).map(name =>
                [name, title(name), PROFILE_ICONS[name]]));
            this._profilePicker.setActive(s.profile);

            this._renderPower(s);
            this._renderCpu(s);
            this._renderUndervolt(s);
            this._renderFans(s);
            this._renderLighting(s);
            this._renderBattery(s);
            this._renderAutoswitch(s);
            this._renderSystem(s);
            this._renderTelemetry(s);
        } finally {
            this._syncing = false;
        }
    }

    _renderPower(s) {
        const available = s.features.tdp;
        this._powerSub.visible = available;
        if (!available)
            return;
        const t = s.tdp;
        const values = t.values ?? {};
        const v = [values.pl1SPL ?? 60, values.pl2SPPT ?? 70, values.fppt ?? 80];
        const busy = this._tdpSliders.some(sl => sl.busy);
        if (!busy) {
            this._tdpSliders.forEach((sl, i) => sl.setValue(v[i]));
        }
        this._tdpMode.label.text = t.active
            ? `Custom · ${v.join(' / ')} W` : `Firmware-managed · ${v.join(' / ')} W`;
        const preset = t.active
            ? TDP_PRESETS.find(([, w]) => w && JSON.stringify(w) === JSON.stringify(v))?.[0] ?? null
            : 'auto';
        this._tdpPresets.setActive(preset);
        this._setStatus(this._powerSub, `${v[0]} W`);
        this._syncTdpWarning(busy ? this._tdpSliders[0].value : v[0]);
    }

    _renderCpu(s) {
        this._cpuSub.visible = s.features.cpuPower;
        if (!this._cpuSub.visible)
            return;
        const cpu = s.cpuPower ?? {};
        const choices = (cpu.eppChoices.length ? cpu.eppChoices : [cpu.epp].filter(Boolean))
            .map(k => [k, EPP_TITLES[k] || k, 'emblem-system-symbolic']);
        this._eppPicker.setChoices(choices);
        this._eppPicker.setActive(cpu.epp || null);
        this._boostSwitch.setToggleState(cpu.boost !== false);
        if (!this._cpuMin.busy && cpu.minFrequencyKHz)
            this._cpuMin.setValue(cpu.minFrequencyKHz / 1000 / 1000);
        const mhz = khz => (has(khz) ? Math.round(khz / 1000) : '—');
        this._cpuStatus.label.text =
            `${EPP_TITLES[cpu.epp] || cpu.epp || '—'} · min ${mhz(cpu.minFrequencyKHz)} MHz`;
        this._setStatus(this._cpuSub, mhzText(s.telemetry.cpuClockMHz));
    }

    _renderUndervolt(s) {
        this._uvSub.visible = s.features.undervolt;
        if (!this._uvSub.visible)
            return;
        const uv = s.undervolt;
        if (!this._uvSlider.busy && uv)
            this._uvSlider.setValue(uv.cpuCO);
        this._setStatus(this._uvSub, uv?.active ? `${uv.cpuCO} mV` : 'stock');
    }

    _renderFans(s) {
        this._fansSub.visible = s.features.fanCurve;
        if (!this._fansSub.visible)
            return;
        const fc = s.fanCurve;
        const custom = fc.active && fc.points.length > 0;
        this._fanPicker.setActive(custom ? null : 'auto');
        const curve = custom ? fc.points.map(p => [p.temp, p.pwm / 255]) : null;
        this._fanCurve.set(curve, null);
        const safety = fc.safetyActive;
        this._fanSafety.visible = safety;
        this._fanSafety.label.text = 'Safety curve active: high power limits raised the fan floor';
        const name = custom ? 'Custom' : 'Firmware';
        this._fanStatus.label.text = custom ? `Custom curve${safety ? ' · overridden by the safety floor' : ''}`
            : `The ${s.profile ?? 'firmware'} profile's own fan table`;
        this._setStatus(this._fansSub, name);
    }

    _renderLighting(s) {
        const f = s.features;
        const zones = ['keyboard', 'lightbar'].filter(z => f[`lighting${title(z)}`] ||
            (z === 'keyboard' ? f.lightingKeyboard : f.lightingLightbar));
        this._lightSub.visible = zones.length > 0;
        if (!zones.length)
            return;
        const l = s.lighting;
        if (!this._brightness.busy)
            this._brightness.setValue(l.base.brightness);
        this._zonePicker.setChoices(zones.map(z => [z, title(z), ZONE_ICONS[z] ?? 'keyboard-brightness-symbolic']));
        this._zonePicker.setActiveSet(zones.filter(z => l.zones[z].enabled));
        const cur = l.zones[zones.includes('keyboard') ? 'keyboard' : zones[0]];
        this._modes.setActive(cur.mode);
        this._swatches.setActive(cur.color);
        this._speeds.setActive(cur.speed);
        this._lightPreview.set({...cur, brightness: l.base.brightness,
            on: zones.some(z => l.zones[z].enabled)});
        this._setStatus(this._lightSub, BRIGHTNESS[l.base.brightness] ?? '');
    }

    _renderBattery(s) {
        const available = s.features.batteryLimit;
        this._batterySub.visible = available;
        if (!available)
            return;
        const limit = s.batteryLimit;
        if (has(limit) && !this._charge.busy)
            this._charge.setValue(limit);
        this._chargePicker.setActive(CHARGE_PRESETS.includes(limit) ? limit : null);
        this._batteryTile.bar.setMarker(has(limit) ? limit / 100 : null);
        const b = s.telemetry.battery;
        if (b && has(b.percent)) {
            const power = has(b.powerW) && b.powerW > 0 ? ` · ${b.powerW.toFixed(1)} W` : '';
            this._batteryTile.set(fmt(b.percent, '%'), (b.percent ?? 0) / 100,
                has(b.percent) && b.percent <= 15 && !b.charging ? 2 : 0,
                `${b.status || (s.powerSource === 'ac' ? 'Plugged in' : 'On battery')}${power}`
                + (has(limit) ? ` · stops charging at ${limit}%` : ''));
        }
        this._setStatus(this._batterySub, has(limit) ? `Limit ${limit}%` : '');
    }

    _renderAutoswitch(s) {
        const a = s.powerPolicy;
        const available = s.presets.length > 0;
        this._autoSub.visible = available;
        if (!available)
            return;
        const choices = s.presets.map(n => [n, n]);
        this._autoSwitch.setToggleState(Boolean(a?.enabled));
        this._autoAc.setChoices(choices);
        this._autoBattery.setChoices(choices);
        this._autoAc.setActive(a?.acPreset || null);
        this._autoBattery.setActive(a?.batteryPreset || null);
        this._setStatus(this._autoSub, a?.enabled ? 'On' : 'Off');
    }

    _renderSystem(s) {
        const f = s.features;
        const caps = {boot_sound: f.bootSound, panel_overdrive: f.panelOverdrive};
        for (const [key, sw] of this._toggleItems)
            sw.visible = caps[key] === true;
        // Current values come as raw state fields (not in the model yet).
        const raw = this._state?.raw ?? {};
        for (const [key, sw] of this._toggleItems) {
            if (!sw.visible || this._syncing)
                continue;
            const v = raw[key === 'boot_sound' ? 'boot_sound' : 'panel_overdrive'];
            if (has(v))
                sw.setToggleState(v > 0);
        }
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
            const now = this._sleep.sleepAfter(this._state?.powerSource === 'battery' ? 'battery' : 'ac');
            this._setStatus(this._sleepSub, awake ? 'Kept awake' : now ? `After ${sleepLabel(now)}` : 'Never');
        } finally {
            this._sleepSyncing = false;
        }
    }

    /** Lay the tiles out; a no-op while the layout stays the same. */
    _syncLayout() {
        const online = this._state !== null;
        const layout = online ? DEFAULT_LAYOUT : [];
        const keys = layout.filter(k => drawable(k) && (k !== 'npu' || npuPresent(this._state)));
        const sig = keys.join(' ');
        if (sig !== this._tileKeys) {
            this._tileKeys = sig;
            this._tileGrid.destroy_all_children();
            this._tiles = new Map();
            keys.forEach((key, i) => {
                const tile = new Tile(tileIcon(key), tileCaption(key), {});
                const wide = i === keys.length - 1 && keys.length % 2 === 1;
                this._tileGrid.layout_manager.attach(tile, i % 2, Math.floor(i / 2), wide ? 2 : 1, 1);
                this._tiles.set(key, tile);
            });
        }
        this._tileGrid.visible = keys.length > 0;
        if (this.menu.isOpen)
            this._fitReadout();
    }

    _renderTelemetry(s) {
        const t = s.telemetry;
        const dial = (key, value, max) => {
            const r = this._rings[key];
            r.visible = has(value) || key === 'cpu';
            r.value.text = has(value) ? `${Math.round(value)}°` : '—';
            r.set(has(value) ? value / max : 0, tempLevel(value));
        };
        dial('cpu', t.cpuTemp, TEMP_MAX);
        dial('gpu', t.gpuTemp, TEMP_MAX);
        // The middle dial is the package power ring (no second package sensor
        // in z13ctl-plus telemetry) — a fraction of the fast-boost ceiling.
        const pwr = this._rings.apu;
        pwr.value.text = has(t.apuPowerW) ? `${t.apuPowerW.toFixed(0)}W` : '—';
        pwr.set(has(t.apuPowerW) ? t.apuPowerW / POWER_MAX : 0, 0);
        this._statsPower.text = `${fmt(t.apuPowerW, ' W', 1)} package power`
            + (t.gpuPowerW != null ? ` · ${fmt(t.gpuPowerW, ' W', 1)} GPU` : '');
        this._panelLabel.text = '';
        this._panelLabel.visible = false;
        this._fanCurve.setTemp(has(t.cpuTemp) ? t.cpuTemp : null);
        for (const [key, tile] of this._tiles)
            tile.set(...readTile(key, s));
    }

    /** Dim value shown at the right of a submenu row, before its arrow. */
    _setStatus(sub, text) {
        if (!sub._z13Status) {
            sub._z13Status = new St.Label({style_class: 'z13-status',
                y_align: Clutter.ActorAlign.CENTER});
            sub.insert_child_below(sub._z13Status, sub._triangleBin);
        }
        sub._z13Status.text = text;
    }

    _onDestroy() {
        this._cancellable.cancel();
        this._sleep?.disconnect();
        if (this._settingsId) {
            St.Settings.get().disconnect(this._settingsId);
            this._settingsId = 0;
        }
    }
});
