// Transport copied from z13client.js (this repository, main branch) —
// verified GJS bindings for the z13ctl-plus Unix socket; see file header below.
// z13client.js — GJS client for the z13ctl-plus daemon Unix socket.
//
// Protocol: one JSON object per line, request → single JSON response line.
// "subscribe" keeps the connection open and streams {"event":"..."} lines.
//
// Verified against GNOME Shell 50 / GJS 1.88 GI bindings:
//   client.connect_async(addr, cancellable, callback) → void, then connect_finish
//   out.write_bytes(bytes, cancellable)               → n_written (sync)
//   inp.read_bytes(n, cancellable)                    → GLib.Bytes (sync, blocks —
//     only used in short-lived request() with a 2s socket timeout)
//   inp.read_bytes_async(n, priority, cancellable, cb)
//     + read_bytes_finish                              → async loop for subscribe()
//   Gio.Socket.set_timeout(0)                          → clear timeout for streams
//
// (read_nonblocking is NOT introspectable in GJS; is_readable() polling is
// replaced by the async read loop — do not reintroduce either.)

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
 * Fully event-driven: read_bytes_async/read_bytes_finish re-arm in a loop.
 * (read_nonblocking is not introspectable in GJS and must not be used;
 * sync read_bytes would block the shell main loop.)
 */
export function subscribe(onEvent) {
    let cancelled = false;
    let retryTimer = 0;
    let conn = null;
    let lineBuf = '';

    const cleanup = () => {
        try { conn?.close(null); } catch {}
        conn = null;
    };

    const scheduleReconnect = () => {
        if (cancelled || retryTimer)
            return;
        retryTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
            retryTimer = 0;
            start();
            return GLib.SOURCE_REMOVE;
        });
    };

    const handleLine = line => {
        try {
            const msg = JSON.parse(line);
            if (msg.event)
                onEvent(msg.event);
            else if (msg.ok === false)
                console.warn(`[z13ctl] subscribe: ${msg.error ?? 'rejected'}`);
        } catch {}
    };

    const readLoop = inp => {
        if (cancelled)
            return;
        inp.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, null, (src, res) => {
            if (cancelled)
                return;
            try {
                const bytes = src.read_bytes_finish(res);
                if (bytes.length === 0) {
                    // EOF — daemon went away.
                    cleanup();
                    scheduleReconnect();
                    return;
                }
                lineBuf += bytesToString(bytes);
                let nl;
                while ((nl = lineBuf.indexOf('\n')) >= 0) {
                    handleLine(lineBuf.slice(0, nl));
                    lineBuf = lineBuf.slice(nl + 1);
                }
                readLoop(inp);
            } catch (e) {
                console.warn(`[z13ctl] subscribe read failed: ${e.message}`);
                cleanup();
                scheduleReconnect();
            }
        });
    };

    const start = () => {
        if (cancelled)
            return;
        lineBuf = ''; // never carry a partial line across connections
        connect().then(c => {
            if (cancelled) {
                c.close(null);
                return;
            }
            conn = c;
            // The connect timeout would kill the long-lived event stream;
            // clear it for the socket's lifetime.
            try { c.get_socket().set_timeout(0); } catch {}
            const inp = c.get_input_stream();
            c.get_output_stream().write_bytes(
                toBytes(JSON.stringify({
                    cmd: 'subscribe',
                    events: ['state-changed', 'gui-toggle'],
                }) + '\n'),
                null);
            readLoop(inp); // first line is the {"ok":true} ack; harmless to parse
        }).catch(() => scheduleReconnect());
    };

    start();

    return () => {
        cancelled = true;
        if (retryTimer) {
            GLib.source_remove(retryTimer);
            retryTimer = 0;
        }
        cleanup();
    };
}
