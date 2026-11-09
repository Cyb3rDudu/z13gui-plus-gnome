// ng/backend.js — the single seam between the ported UI and z13ctl-plus.
//
// Responsibilities:
//  - own the socket lifecycle (request/subscribe from socket.js),
//  - normalize every raw state into the UI model (model.js),
//  - dispatch translated intents (intents.js),
//  - expose destroy() that releases everything (connection, retry timers).
//
// The UI never sees wire formats: it gets model objects and intent names.

import GLib from 'gi://GLib';

import { request, subscribe } from './socket.js';
import { normalizeState } from './model.js';
import { translateIntent } from './intents.js';

export class Z13Backend {
    /**
     * @param {object} handlers
     * @param {function} handlers.onModel   - called with the normalized model
     *                                        (or null when the daemon is down)
     * @param {function} [handlers.onEvent] - raw daemon event names
     */
    constructor({ onModel, onEvent } = {}) {
        this._onModel = onModel ?? (() => {});
        this._onEvent = onEvent ?? (() => {});
        this._destroyed = false;
        this._subCancel = null;
        this._pollTimer = 0;
        this._inFlight = false;
        this._lastToggleAt = 0;
    }

    /** Connect subscription and fetch the first state. */
    start() {
        this._subCancel = subscribe(event => this._handleEvent(event));
        this.refresh();
    }

    /** Release every connection, timer and callback. Safe to call twice. */
    destroy() {
        this._destroyed = true;
        this._subCancel?.();
        this._subCancel = null;
        if (this._pollTimer) {
            GLib.source_remove(this._pollTimer);
            this._pollTimer = 0;
        }
        this._onModel = () => {};
        this._onEvent = () => {};
    }

    /** Fetch get-state and push the normalized model (null when offline). */
    async refresh() {
        if (this._destroyed)
            return;
        // Coalesce concurrent refreshes; the last call wins on completion.
        if (this._inFlight)
            return;
        this._inFlight = true;
        let model = null;
        try {
            const resp = await request({ cmd: 'get-state' });
            if (resp) {
                if (!resp.ok)
                    throw new Error(resp.error || 'get-state failed');
                model = normalizeState(resp.state);
            }
        } catch (e) {
            console.warn(`[z13-ng] get-state failed: ${e.message}`);
        }
        this._inFlight = false;
        if (this._destroyed)
            return;
        this._onModel(model);
    }

    /**
     * Send a UI intent (translated via intents.js). Returns the response
     * object, or null when the daemon was unreachable. Always refreshes
     * afterwards so the UI reflects actual hardware state, not optimism.
     */
    async sendIntent(name, args) {
        const req = translateIntent(name, args);
        if (req.unsupported) {
            console.warn(`[z13-ng] unsupported intent ${name}: ${req.reason}`);
            return null;
        }
        const resp = await this._send(req);
        await this.refresh();
        return resp;
    }

    /** Send a raw command object (escape hatch for UI-specific commands). */
    async _send(req) {
        if (this._destroyed)
            return null;
        try {
            const resp = await request(req);
            if (resp && !resp.ok)
                console.warn(`[z13-ng] ${req.cmd}: ${resp.error}`);
            return resp;
        } catch (e) {
            console.warn(`[z13-ng] ${req.cmd} failed: ${e.message}`);
            return null;
        }
    }

    _handleEvent(event) {
        if (this._destroyed)
            return;
        if (event === 'state-changed') {
            this.refresh();
        } else if (event === 'gui-toggle') {
            // Armoury Crate button; debounce duplicated hardware events
            // (same policy as the existing extension and z13gui-plus).
            const now = GLib.get_monotonic_time();
            if (now - this._lastToggleAt < 250 * 1000)
                return;
            this._lastToggleAt = now;
            this._onEvent('gui-toggle');
        } else {
            this._onEvent(event);
        }
    }
}
