import assert from "node:assert/strict";
import test from "node:test";
import { createEventReader } from "../lib/tirion-events.js";

// Pushes the chunks in order, ends the stream, and returns the events and the unparsed count.
function read(chunks) {
    const events = [];
    const reader = createEventReader({ onEvent: (event) => events.push(event) });
    for (const chunk of chunks) reader.push(chunk);
    return { events, ...reader.end() };
}

test("reads each JSON object line as an event and counts the other non-blank lines as unparsed", () => {
    const stdout = Buffer.from('{"type":"a"}\n\nplain text\n["an","array"]\n   \n{"type":"b"}\r\n42\n');
    assert.deepEqual(read([stdout]), { events: [{ type: "a" }, { type: "b" }], unparsed: 3 });
});

test("a chunk may end inside a line or inside a multi-byte character", () => {
    const stdout = Buffer.from('{"message":"café"}\n{"message":"ok"}\n');
    const accent = stdout.indexOf(0xc3);
    const second = stdout.indexOf("ok");
    const chunks = [stdout.subarray(0, accent + 1), stdout.subarray(accent + 1, second), stdout.subarray(second)];
    assert.deepEqual(read(chunks), { events: [{ message: "café" }, { message: "ok" }], unparsed: 0 });
});

test("reading one byte at a time gives the same events as reading the whole stdout", () => {
    const stdout = Buffer.from('{"message":"café"}\nplain\n{"n":2}');
    assert.deepEqual(read([...stdout].map((byte) => Buffer.from([byte]))), read([stdout]));
    assert.deepEqual(read([stdout]), { events: [{ message: "café" }, { n: 2 }], unparsed: 1 });
});

test("a line longer than 8 MiB is dropped up to its newline and counted once, and the lines after it are read", () => {
    const chunkBytes = 1 << 20;
    const long = Buffer.alloc(8 * chunkBytes + 1, "x");
    const chunks = [Buffer.from('{"before":1}\n')];
    for (let offset = 0; offset < long.length; offset += chunkBytes) chunks.push(long.subarray(offset, offset + chunkBytes));
    chunks.push(Buffer.from('\n{"after":2}\n'));
    assert.deepEqual(read(chunks), { events: [{ before: 1 }, { after: 2 }], unparsed: 1 });
});

test("a line of exactly 8 MiB is still read as an event", () => {
    const limit = 8 * 1024 * 1024;
    const prefix = Buffer.from('{"text":"');
    const suffix = Buffer.from('"}\n');
    // The suffix's closing quote and brace are part of the line; only its newline is not.
    const body = Buffer.alloc(limit - prefix.length - (suffix.length - 1), "x");
    assert.deepEqual(read([prefix, body, suffix]), { events: [{ text: body.toString() }], unparsed: 0 });
});

test("a last line without a newline is read when it is a whole object, and counted as unparsed when it is not", () => {
    assert.deepEqual(read([Buffer.from('{"a":1}\n{"b":2}')]), { events: [{ a: 1 }, { b: 2 }], unparsed: 0 });
    assert.deepEqual(read([Buffer.from('{"a":1}\n{"b":')]), { events: [{ a: 1 }], unparsed: 1 });
});

test("an empty stream has no events and nothing unparsed", () => {
    assert.deepEqual(read([]), { events: [], unparsed: 0 });
    assert.deepEqual(read([Buffer.alloc(0)]), { events: [], unparsed: 0 });
});
