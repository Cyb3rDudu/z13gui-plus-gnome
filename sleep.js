// sleep.js — sleep/blank settings, ported unchanged from wabibito/z13-control
// v0.1.3 extension.js (Copyright 2026 NA Research, Apache License 2.0 — see
// ATTRIBUTION.md). GNOME's own settings: the same keys Settings > Power
// writes, so all three fronts always agree. No daemon involved.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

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
// Async file IO only: the shell process must never block on disk.
const readJsonFile = async path => {
    const f = Gio.File.new_for_path(path);
    const [, bytes] = await new Promise((resolve, reject) =>
        f.load_contents_async(null, (src, res) => {
            try { resolve(src.load_contents_finish(res)); }
            catch (e) { reject(e); }
        }));
    return JSON.parse(new TextDecoder().decode(bytes));
};
const writeJsonFile = async (path, obj) => {
    const f = Gio.File.new_for_path(path);
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    await new Promise((resolve, reject) =>
        f.replace_contents_bytes_async(bytes, null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, null, (src, res) => {
                try { src.replace_contents_finish(res); resolve(); }
                catch (e) { reject(e); }
            }));
};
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

    dispose() {
        this.disconnect();
        this.power = null;
        this.session = null;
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

    async setKeepAwake(on) {
        if (on === this.keepAwake())
            return;
        if (on) {
            const saved = {idle_delay: this.session.get_uint('idle-delay')};
            for (const src of SLEEP_SOURCES)
                saved[`${src}_type`] = this.power.get_string(`sleep-inactive-${src}-type`);
            GLib.mkdir_with_parents(GLib.path_get_dirname(KEEP_AWAKE_FILE), 0o700);
            try { await writeJsonFile(KEEP_AWAKE_FILE, saved); } catch (e) { log(`z13: keep-awake write failed: ${e}`); }
            for (const src of SLEEP_SOURCES)
                this.power.set_string(`sleep-inactive-${src}-type`, 'nothing');
            this.session.set_uint('idle-delay', 0);
            return;
        }
        let saved = {};
        try {
            saved = await readJsonFile(KEEP_AWAKE_FILE);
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

export {SleepSettings, sleepLabel, sleepChoices, SLEEP_SOURCES, BLANK_CHOICES, SLEEP_CHOICES};
