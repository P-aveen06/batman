import assert from "node:assert/strict";
import { test } from "node:test";
import { BoardError } from "../lib/board-client.js";
import { createStatusReporter } from "../lib/board-status.js";

// Each call takes the next answer: "ok", or an error to throw. Calls past the list are answered "ok".
function fakeBoard(answers) {
    const sent = [];
    return {
        sent,
        async status(body) {
            sent.push(body);
            const answer = answers.shift() ?? "ok";
            if (answer !== "ok") throw answer;
        },
    };
}

function fakeLog() {
    const entries = [];
    return { entries, warn: (event, fields) => entries.push({ event, ...fields }) };
}

const unanswered = () => new BoardError(undefined, "Board request failed", "transient");

test("a status is sent as it is, and a success logs nothing", async () => {
    const board = fakeBoard([]);
    const log = fakeLog();
    const reporter = createStatusReporter({ board, log });
    assert.equal(await reporter.report({ state: "running" }), true);
    assert.deepEqual(board.sent, [{ state: "running" }]);
    assert.deepEqual(log.entries, []);
});

test("a failed status never reaches the caller, and is logged once for each outage", async () => {
    const board = fakeBoard([unanswered(), unanswered(), "ok", unanswered()]);
    const log = fakeLog();
    const reporter = createStatusReporter({ board, log });
    assert.equal(await reporter.report({ state: "running" }), false);
    assert.equal(await reporter.report({ state: "running" }), false);
    assert.equal(await reporter.report({ state: "running" }), true);
    assert.equal(await reporter.report({ state: "running" }), false);
    assert.equal(board.sent.length, 4);
    assert.deepEqual(log.entries.map(({ event, details }) => [event, details.reason]), [
        ["recovery", "status_report_failed"],
        ["recovery", "status_report_failed"],
    ]);
});

test("a board without the status route is asked no more, and its 404 is logged once", async () => {
    const board = fakeBoard([new BoardError(404, "Request rejected")]);
    const log = fakeLog();
    const reporter = createStatusReporter({ board, log });
    assert.equal(await reporter.report({ state: "running" }), false);
    assert.equal(await reporter.report({ state: "waiting" }), false);
    assert.equal(board.sent.length, 1, "no status is sent after the 404");
    assert.deepEqual(log.entries, [{ event: "recovery", details: { reason: "status_unsupported" } }]);
});
