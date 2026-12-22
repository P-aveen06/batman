import assert from "node:assert/strict";
import { test } from "node:test";
import { createContact } from "../lib/contact.js";

const START = Date.parse("2026-12-22T10:00:00.000Z");
const MINUTE = 60_000;
const iso = (ms) => new Date(ms).toISOString();

function manualClock() {
    let now = START;
    return { now: () => now, advance: (ms) => { now += ms; } };
}

test("a missed request, then an answer three minutes after the last answer, is a lost contact that starts at that answer", () => {
    const clock = manualClock();
    const contact = createContact({ clock });
    clock.advance(MINUTE);
    contact.answered();
    clock.advance(10_000);
    contact.missed();
    clock.advance(3 * MINUTE - 10_000);
    contact.answered();
    assert.deepEqual(contact.take(), { since: iso(START + MINUTE) });
    assert.equal(contact.take(), null, "a lost contact is taken once");
});

test("a gap shorter than three minutes is not a lost contact, and a long gap without a missed request is not one either", () => {
    const clock = manualClock();
    const contact = createContact({ clock });
    clock.advance(MINUTE);
    contact.answered();
    clock.advance(10_000);
    contact.missed();
    clock.advance(60_000);
    contact.answered();
    assert.equal(contact.take(), null);
    clock.advance(10 * MINUTE);
    contact.answered();
    assert.equal(contact.take(), null);
});

test("a later lost contact is reported on its own, from its own last answer", () => {
    const clock = manualClock();
    const contact = createContact({ clock });
    clock.advance(MINUTE);
    contact.answered();
    clock.advance(10_000);
    contact.missed();
    clock.advance(3 * MINUTE - 10_000);
    contact.answered();
    contact.take();
    clock.advance(MINUTE);
    contact.answered();
    clock.advance(10_000);
    contact.missed();
    clock.advance(3 * MINUTE);
    contact.answered();
    assert.deepEqual(contact.take(), { since: iso(START + 5 * MINUTE) });
});
