// z13client.js — GJS client for the z13ctl-plus daemon Unix socket.
//
// Protocol: one JSON object per line, request → single JSON response line.
// "subscribe" keeps the connection open and streams {"event":"..."} lines.
//
// Verified against GNOME Shell 50 / GJS 1.88 GI bindings:
//   client.connect_async(addr, cancellable, callback) → void, then connect_finish
//   out.write_bytes(bytes, cancellable)               → n_written (sync)
//   inp.read_bytes(n, cancellable)                    → GLib.Bytes (sync, blocks)
//   inp.is_readable()                                 → bool
//   inp.read_nonblocking(n, cancellable)              → GLib.Bytes | null

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const SOCKET_NAME = 'z13ctl-plus/z13ctl-plus.sock';
const CONNECT_TIMEOUT_S = 2;

export function socketPath() {
    const runtime = GLib.getenv('XDG_RUNTIME_DIR') ?? '/tmp';
    return `${runtime}/${SOCKET_NAME}`;
}

function address() {
    return new Gio.UnixSocketAddress({ path: socketPath() });
}

function toBytes(str) {
    const buf = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) buf[i] = str.charCodeAt(i);
    return new GLib.Bytes(buf);
}

function bytesToString(gbytes) {
    return new TextDecoder().decode(gbytes.get_data());
}

function connect() {
    return new Promise((resolve, reject) => {
        const client = new Gio.SocketClient();
        // Bound blocking calls so a stuck daemon can never freeze the shell.
        client.timeout = CONNECT_TIMEOUT_S;
        client.connect_async(address(), null, (self, res) => {
            try {
                resolve(client.connect_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

/**
 * Send one command and return the parsed JSON response.
 * Resolves to null if the daemon is not running.
 */
export async function request(req) {
    let conn;
    try {
        conn = await connect();
    } catch {
        return null; // daemon not running
    }
    try {
        const out = conn.get_output_stream();
        const inp = conn.get_input_stream();
        out.write_bytes(toBytes(JSON.stringify(req) + '\n'), null);

        let data = '';
        while (true) {
            const chunk = inp.read_bytes(8192, null);
            data += bytesToString(chunk);
            const nl = data.indexOf('\n');
            if (nl >= 0) return JSON.parse(data.slice(0, nl));
        }
    } finally {
        try { conn.close(null); } catch {}
    }
}

/** Fetch get-state; resolves true on success, false if daemon is down. */
export function getState(onState) {
    return request({ cmd: 'get-state' }).then(resp => {
        if (!resp) return false;
        if (!resp.ok) throw new Error(resp.error || 'get-state failed');
        onState?.(resp.state);
        return true;
    });
}

/**
 * Subscribe to daemon events. Calls onEvent(eventName) per streamed event.
 * Returns a cancel() function. Reconnects automatically after drops.
 *
 * Uses a 1s is_readable() poll — GLib.io_add_watch is not usable for
 * Gio streams from GJS and read_nonblocking keeps the shell responsive.
 */
export function subscribe(onEvent) {
    let cancelled = false;
    let pollTimer = 0;
    let retryTimer = 0;
    let conn = null;
    let inp = null;
    let lineBuf = '';

    const cleanup = () => {
        if (pollTimer) { GLib.source_remove(pollTimer); pollTimer = 0; }
        try { conn?.close(null); } catch {}
        conn = null;
        inp = null;
    };

    const scheduleReconnect = () => {
        retryTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
            retryTimer = 0;
            start();
            return GLib.SOURCE_REMOVE;
        });
    };

    const start = () => {
        if (cancelled) return;
        connect().then(c => {
            if (cancelled) { c.close(null); return; }
            conn = c;
            inp = c.get_input_stream();
            c.get_output_stream().write_bytes(
                toBytes(JSON.stringify({
                    cmd: 'subscribe',
                    events: ['state-changed', 'gui-toggle'],
                }) + '\n'),
                null);

            // Handshake ack {"ok":true}
            try {
                const ack = inp.read_bytes(8192, null);
                const parsed = JSON.parse(bytesToString(ack).split('\n')[0]);
                if (!parsed.ok) console.warn(`[z13ctl] subscribe: ${parsed.error}`);
            } catch {}

            pollTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                if (cancelled) return GLib.SOURCE_REMOVE;
                try {
                    if (!inp.is_readable()) return GLib.SOURCE_CONTINUE;
                    const b = inp.read_nonblocking(8192, null);
                    if (b === null || b.length === 0) return GLib.SOURCE_CONTINUE;
                    lineBuf += bytesToString(b);
                    let nl;
                    while ((nl = lineBuf.indexOf('\n')) >= 0) {
                        const line = lineBuf.slice(0, nl);
                        lineBuf = lineBuf.slice(nl + 1);
                        try {
                            const msg = JSON.parse(line);
                            if (msg.event) onEvent(msg.event);
                        } catch {}
                    }
                    return GLib.SOURCE_CONTINUE;
                } catch {
                    cleanup();
                    scheduleReconnect();
                    return GLib.SOURCE_REMOVE;
                }
            });
        }).catch(() => {
            if (!cancelled) scheduleReconnect();
        });
    };

    start();

    return () => {
        cancelled = true;
        cleanup();
        if (retryTimer) { GLib.source_remove(retryTimer); retryTimer = 0; }
    };
}
