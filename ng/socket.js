// ng/socket.js — fully asynchronous client for the z13ctl-plus daemon socket.
//
// Transport copied and reworked from z13client.js (this repository, main
// branch). Every potentially blocking operation is asynchronous:
//   Gio.SocketClient.connect_async + connect_finish
//   OutputStream.write_bytes_async + write_bytes_finish
   // InputStream.read_bytes_async + read_bytes_finish
// The shell main loop is never blocked; reads have a hard request timeout
// enforced with GLib.Timeout + Gio.Cancellable (the socket client's own
// timeout property also bounds connect + request/response).
//
// Line framing, UTF-8 across chunk boundaries, size limits and EOF handling
// live in ng/framing.js (pure, unit-tested).
//
// Public API:
//   request(req, opts?)          → Promise<message|null>  (null: daemon down)
//   subscribe(handlers)          → cancel()               (streams events)
// subscribe handlers: { onEvent(name), onUp(), onDown(reason) }

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { LineAssembler, parseMessage, FramingError } from './framing.js';

const SOCKET_NAME = 'z13ctl-plus/z13ctl-plus.sock';
const CONNECT_TIMEOUT_S = 2;   // bounds connect (and the request exchange)
const READ_TIMEOUT_MS = 3000;  // per-request deadline for the response line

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

function bytesToArray(gbytes) {
    return gbytes.get_data(); // Uint8Array view — feeds the streaming decoder
}

/** Promise wrappers around the async GIO calls (verified introspection). */
function connectAsync() {
    return new Promise((resolve, reject) => {
        const client = new Gio.SocketClient();
        client.timeout = CONNECT_TIMEOUT_S;
        client.connect_async(address(), null, (_self, res) => {
            try {
                resolve({ conn: client.connect_finish(res) });
            } catch (e) {
                reject(e);
            }
        });
    });
}

function writeAsync(stream, bytes, cancellable) {
    return new Promise((resolve, reject) => {
        stream.write_bytes_async(bytes, GLib.PRIORITY_DEFAULT, cancellable, (src, res) => {
            try {
                resolve(src.write_bytes_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function readAsync(stream, cancellable) {
    return new Promise((resolve, reject) => {
        stream.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, cancellable, (src, res) => {
            try {
                resolve(src.read_bytes_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

/** Arm a timeout that cancels `cancellable`; returns a clear() function. */
function armTimeout(cancellable, ms) {
    const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        cancellable.cancel();
        return GLib.SOURCE_REMOVE;
    });
    return () => GLib.source_remove(id);
}

/**
 * Send one command and resolve with the parsed response message.
 * Resolves to null when the daemon is unreachable; rejects on truncated,
 * oversized or malformed responses and on timeout.
 */
export async function request(req) {
    const cancellable = new Gio.Cancellable();
    let conn = null;
    let clearTimer = null;
    try {
        try {
            const { conn: c } = await connectAsync();
            conn = c;
        } catch {
            return null; // daemon not running — not an error for callers
        }
        clearTimer = armTimeout(cancellable, READ_TIMEOUT_MS);
        await writeAsync(conn.get_output_stream(),
            toBytes(JSON.stringify(req) + '\n'), cancellable);

        const inp = conn.get_input_stream();
        const asm = new LineAssembler();
        // Read until the first complete line. The connection is closed by the
        // daemon after one response, so EOF before a full line is an error.
        while (true) {
            const bytes = await readAsync(inp, cancellable);
            if (bytes.length === 0)
                throw new FramingError('EOF before a complete response line');
            const lines = asm.feed(bytesToArray(bytes));
            if (lines.length > 0)
                return parseMessage(lines[0]);
        }
    } finally {
        clearTimer?.();
        cancellable.cancel(); // aborts anything still in flight
        if (conn) {
            try { conn.close(null); } catch {}
        }
    }
}

/**
 * Subscribe to daemon events. Returns cancel().
 * handlers: { onEvent(name), onUp(), onDown(reason) }
 * Reconnects automatically with a 5 s backoff; onUp fires after the
 * subscription is acknowledged (i.e. after every successful (re)connect).
 */
export function subscribe({ onEvent, onUp, onDown } = {}) {
    let cancelled = false;
    let retryTimer = 0;
    let conn = null;
    let cancellable = null;
    let up = false;

    const cleanup = () => {
        try { conn?.close(null); } catch {}
        conn = null;
        cancellable?.cancel();
        cancellable = null;
        if (up) {
            up = false;
            onDown?.('closed');
        }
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

    const readLoop = inp => {
        if (cancelled)
            return;
        readAsync(inp, cancellable).then(bytes => {
            if (cancelled)
                return;
            if (bytes.length === 0) {
                cleanup();
                scheduleReconnect();
                return;
            }
            try {
                const asm = new LineAssembler();
                for (const line of asm.feed(bytesToArray(bytes)))
                    dispatchLine(line);
            } catch (e) {
                console.warn(`[z13-ng] event framing error: ${e.message}`);
            }
            readLoop(inp);
        }).catch(e => {
            if (cancelled)
                return;
            console.warn(`[z13-ng] subscribe read failed: ${e.message}`);
            cleanup();
            scheduleReconnect();
        });
    };

    const dispatchLine = line => {
        try {
            const msg = parseMessage(line);
            if (!msg)
                return;
            if (msg.event)
                onEvent?.(msg.event);
            else if (msg.ok === true && !up) {
                up = true; // the {"ok":true} ack doubles as "connection up"
                onUp?.();
            } else if (msg.ok === false)
                console.warn(`[z13-ng] subscribe: ${msg.error ?? 'rejected'}`);
        } catch (e) {
            console.warn(`[z13-ng] event parse error: ${e.message}`);
        }
    };

    const start = () => {
        if (cancelled)
            return;
        cancellable = new Gio.Cancellable();
        // The client timeout would kill the long-lived stream; clear it
        // once the handshake completes.
        connectAsync().then(({ conn: c }) => {
            if (cancelled) {
                try { c.close(null); } catch {}
                return;
            }
            conn = c;
            try { c.get_socket().set_timeout(0); } catch {}
            const inp = c.get_input_stream();
            writeAsync(c.get_output_stream(), toBytes(JSON.stringify({
                cmd: 'subscribe',
                events: ['state-changed', 'gui-toggle'],
            }) + '\n'), cancellable).then(() => {
                readLoop(inp);
            }).catch(e => {
                console.warn(`[z13-ng] subscribe write failed: ${e.message}`);
                cleanup();
                scheduleReconnect();
            });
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
