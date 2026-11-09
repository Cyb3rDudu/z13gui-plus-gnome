// ng/ui.js — panel menu for Z13 Control NG.
//
// Ported from wabibito/z13-control v0.1.3 extension.js
// (Copyright 2026 NA Research, Apache-2.0 — see ATTRIBUTION.md).
// Status: initial port slice. This iteration carries the indicator shell,
// offline handling, profile switching and the telemetry headline; the
// remaining sections (TDP, fan, lighting, battery, CPU policy) are ported
// on top of it in later steps and are hidden until then.
//
// The UI consumes normalized models (ng/model.js) and emits intent names
// (ng/intents.js); it never touches the socket or wire formats.

import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { PROFILES } from './model.js';

const PROFILE_ICONS = {
    quiet: 'power-profile-power-saver-symbolic',
    balanced: 'power-profile-balanced-symbolic',
    performance: 'power-profile-performance-symbolic',
};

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

        this._status = new St.Label({
            text: 'Z13 NG — offline',
            style_class: 'z13ng-status',
        });
        this.menu.add_child(this._status);

        // --- Profile section (core feature) ---------------------------------
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._profileItem = new PopupMenu.PopupSubMenuMenuItem(_('Profile'), true);
        this._profileItem.icon.icon_name = 'power-profile-symbolic';
        this._profileButtons = new Map();
        for (const name of PROFILES) {
            const item = this._profileItem.menu.addAction(_(name), () => {
                this._sendIntent('SetProfile', [name]);
            });
            item.actor.add_accessible_name?.(name);
            this._profileButtons.set(name, item);
        }
        this.menu.addMenuItem(this._profileItem);

        // --- Telemetry headline (core feature) -------------------------------
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._telemetry = new St.Label({ text: '—', style_class: 'z13ng-telemetry' });
        this.menu.add_child(this._telemetry);
    }

    /** Model arrived (daemon up). */
    update(model) {
        this._status.text = `Z13 NG · ${model.profile ?? '—'}`
            + (model.powerSource ? ` · ${model.powerSource}` : '');

        if (model.profile && PROFILE_ICONS[model.profile])
            this._icon.icon_name = PROFILE_ICONS[model.profile];

        // Reflect the current profile in the submenu (check mark).
        for (const [name, item] of this._profileButtons)
            item.setOrnament(name === model.profile
                ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE);

        // Hide the section entirely when the machine has no platform_profile.
        this._profileItem.visible = model.features.profile;

        const t = model.telemetry;
        const parts = [];
        if (t.cpuTemp != null) parts.push(`CPU ${t.cpuTemp}°C`);
        if (t.gpuTemp != null) parts.push(`GPU ${t.gpuTemp}°C`);
        if (t.cpuFanRPM != null && t.fansAvailable)
            parts.push(`Fan ${t.cpuFanRPM} rpm`);
        if (t.battery)
            parts.push(`Batt ${t.battery.percent ?? '—'}%${t.battery.charging ? ' ⚡' : ''}`);
        this._telemetry.text = parts.length ? parts.join(' · ') : '—';
    }

    /** Daemon unreachable: dim everything, no fake values. */
    setOffline() {
        this._icon.icon_name = 'network-wired-offline-symbolic';
        this._status.text = 'Z13 NG — offline (z13ctl-plus daemon not reachable)';
        this._telemetry.text = '—';
        for (const item of this._profileButtons.values())
            item.setOrnament(PopupMenu.Ornament.NONE);
    }
});
