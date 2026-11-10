// ng/framing.js — pure JSON-lines framing utilities.
//
// Shared by the async socket transport (ng/socket.js) and unit tests
// (tests/framing.test.mjs). No GJS imports: runs under plain node.
//
// Handles: partial reads, UTF-8 code points split across chunk boundaries,
// a hard size limit, and EOF before a complete line (an error, never an
// infinite loop).

const MAX_LINE_BYTES = 1024 * 1024; // 1 MiB — a get-state reply is a few KiB

/**
 * Incremental line assembler with streaming UTF-8 decoding.
 * feed() accepts a Uint8Array (or string) chunk and returns complete lines.
 * finish() must be called on EOF: if buffered bytes remain, that is a
 * truncated final line and throws.
 */
export class LineAssembler {
    constructor({ maxBytes = MAX_LINE_BYTES } = {}) {
        this._maxBytes = maxBytes;
        // GJS's TextDecoder does not implement the `stream` option, so we
        // buffer raw bytes and only decode *complete* lines — a code point
        // split across chunks stays intact because its line is not decoded
        // until its terminating newline has arrived.
        this._decoder = new TextDecoder('utf-8', { fatal: false });
        this._buf = new Uint8Array(0);
    }

    /** @returns {string[]} complete newline-terminated lines */
    feed(chunk) {
        const bytes = typeof chunk === 'string'
            ? new TextEncoder().encode(chunk) : chunk;
        if (bytes.length > this._maxBytes)
            throw new FramingError(`chunk of ${bytes.length} bytes exceeds limit ${this._maxBytes}`);
        if (this._buf.length + bytes.length > this._maxBytes)
            throw new FramingError(`line exceeds ${this._maxBytes} bytes`);
        const merged = new Uint8Array(this._buf.length + bytes.length);
        merged.set(this._buf, 0);
        merged.set(bytes, this._buf.length);
        this._buf = merged;
        return this._drain();
    }

    /** EOF: reject a truncated final line (bytes without a newline). */
    finish() {
        const lines = this._drain();
        if (this._buf.length !== 0)
            throw new FramingError(`EOF inside a line: ${this._buf.length} bytes without newline`);
        return lines;
    }

    _drain() {
        const out = [];
        let start = 0;
        for (let i = 0; i < this._buf.length; i++) {
            if (this._buf[i] === 0x0a) {
                out.push(this._decoder.decode(this._buf.subarray(start, i)));
                start = i + 1;
            }
        }
        this._buf = this._buf.slice(start);
        return out;
    }
}

/** Parse one daemon message line; throws FramingError on garbage. */
export function parseMessage(line) {
    if (line.trim() === '')
        return null; // tolerate blank keep-alive lines
    let msg;
    try {
        msg = JSON.parse(line);
    } catch (e) {
        throw new FramingError(`invalid JSON line: ${e.message}`);
    }
    if (msg === null || typeof msg !== 'object' || Array.isArray(msg))
        throw new FramingError('message is not a JSON object');
    return msg;
}

export class FramingError extends Error {}
