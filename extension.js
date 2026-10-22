// z13ctl-plus GNOME Shell extension — main entry point.
//
// Talks to the z13ctl-plus user daemon over its Unix socket
// ($XDG_RUNTIME_DIR/z13ctl-plus/z13ctl-plus.sock) and exposes the Z13
// indicator in the top bar (profile, fan, TDP, RGB, battery, telemetry).
//
// style.css is picked up automatically by the extension loader.

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { getState, request, subscribe as doSubscribe } from './z13client.js';
import { Z13Indicator } from './ui.js';

export default class Z13Extension extends Extension {
    enable() {
        this._state = null;

        this._indicator = new Z13Indicator(this);
        Main.panel.addToStatusArea('z13ctl', this._indicator);

        // Initial fetch.
        this.refreshState();

        // Live updates: daemon pushes state-changed / gui-toggle events.
        this._lastToggleAt = 0;
        this._subCancel = doSubscribe(event => {
            if (event === 'state-changed') {
                this.refreshState();
            } else if (event === 'gui-toggle') {
                // Armoury Crate button toggles our menu; debounce duplicated
                // hardware events (same as z13gui-plus).
                const now = Date.now();
                if (now - this._lastToggleAt < 250)
                    return;
                this._lastToggleAt = now;
                this._indicator.menu.toggle();
            }
        });
    }

    disable() {
        this._subCancel?.();
        this._subCancel = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._state = null;
    }

    get state() {
        return this._state;
    }

    async refreshState() {
        try {
            const ok = await getState(state => {
                this._state = state;
                this._indicator.update(state);
            });
            if (!ok) this._indicator.setOffline();
        } catch (e) {
            console.warn(`[z13ctl] refresh failed: ${e.message}`);
            this._indicator.setOffline();
        }
    }

    async send(cmd, fields = {}) {
        try {
            const resp = await request({ cmd, ...fields });
            if (resp && !resp.ok)
                console.warn(`[z13ctl] ${cmd}: ${resp.error}`);
        } catch (e) {
            console.warn(`[z13ctl] ${cmd} failed: ${e.message}`);
        }
        await this.refreshState();
    }
}
