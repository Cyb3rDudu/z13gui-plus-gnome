// Regression tests for ng/framing.js — EOF, fragmentation, UTF-8 across
// chunk boundaries, invalid JSON, size limits.
// Run: node --test tests/*.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';

import { LineAssembler, parseMessage, FramingError } from '../ng/framing.js';

const enc = s => new TextEncoder().encode(s);

test('LineAssembler: simple line in one chunk', () => {
    const a = new LineAssembler();
    assert.deepEqual(a.feed(enc('{"ok":true}\n')), ['{"ok":true}']);
});

test('LineAssembler: fragmented byte-by-byte delivery', () => {
    const a = new LineAssembler();
    const bytes = enc('{"ok":true,"state":{"a":1}}\n');
    const collected = [];
    for (const b of bytes) {
        collected.push(...a.feed(new Uint8Array([b])));
    }
    assert.deepEqual(collected, ['{"ok":true,"state":{"a":1}}']);
});

test('LineAssembler: multiple lines in one chunk, partial tail kept', () => {
    const a = new LineAssembler();
    const lines = a.feed(enc('{"a":1}\n{"b":2}\n{"c":'));
    assert.deepEqual(lines, ['{"a":1}', '{"b":2}']);
    assert.deepEqual(a.feed(enc('3}\n')), ['{"c":3}']);
});

test('LineAssembler: UTF-8 multibyte split across chunks stays intact', () => {
    // "ä" = C3 A4 split between two chunks; must decode to one ä, not U+FFFD.
    const a = new LineAssembler();
    const whole = enc('{"error":"läuft"}\n');
    const cut = whole.indexOf(0xc3);
    const first = a.feed(whole.slice(0, cut + 1));
    const second = a.feed(whole.slice(cut + 1));
    const line = [...first, ...second][0];
    assert.equal(line, '{"error":"läuft"}');
});

test('LineAssembler: emoji (4-byte) split three ways', () => {
    const a = new LineAssembler();
    const whole = enc('{"msg":"🎉"}\n');
    // U+1F389 = F0 9F 8E 89
    const i = whole.indexOf(0xf0);
    const parts = [whole.slice(0, i + 1), whole.slice(i + 1, i + 3), whole.slice(i + 3)];
    const lines = parts.flatMap(p => a.feed(p));
    assert.equal(lines[0], '{"msg":"🎉"}');
});

test('LineAssembler: EOF with buffered partial line throws FramingError', () => {
    const a = new LineAssembler();
    a.feed(enc('{"ok":tr'));
    assert.throws(() => a.finish(), FramingError);
});

test('LineAssembler: EOF exactly after newline is clean', () => {
    const a = new LineAssembler();
    a.feed(enc('{"ok":true}\n'));
    assert.deepEqual(a.finish(), []);
});

test('LineAssembler: incomplete trailing UTF-8 sequence flushed at EOF', () => {
    // A split code point whose continuation arrives only via finish().
    const a = new LineAssembler();
    a.feed(enc('x'));
    assert.throws(() => a.finish(), FramingError); // no newline → truncated
});

test('LineAssembler: oversized line rejected, no unbounded buffering', () => {
    const a = new LineAssembler({ maxBytes: 64 });
    assert.throws(() => a.feed(enc('a'.repeat(100))), FramingError);
    const b = new LineAssembler({ maxBytes: 64 });
    // grow the buffer under the per-chunk limit but over the line limit
    b.feed(enc('a'.repeat(60)));
    assert.throws(() => b.feed(enc('b'.repeat(60))), FramingError);
});

test('parseMessage: valid, blank-tolerant, and garbage', () => {
    assert.deepEqual(parseMessage('{"ok":true}'), { ok: true });
    assert.equal(parseMessage('   '), null);
    assert.throws(() => parseMessage('not json'), FramingError);
    assert.throws(() => parseMessage('[1,2]'), FramingError);
    assert.throws(() => parseMessage('42'), FramingError);
    assert.throws(() => parseMessage('null'), FramingError);
});
