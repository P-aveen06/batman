import assert from "node:assert/strict";
import { test } from "node:test";
import { claimsTestsPass, escapeMentions, pathsIn, sanitizeText, stripHtmlComments, truncateBytes } from "../lib/sanitize.js";

test("escapes mentions, preserves addresses and removes complete and unterminated comments", () => {
    const input = "@name (@org/team) a@b.com é@name @_no @-dash @42";
    const escaped = "@\u200bname (@\u200borg/team) a@b.com é@name @_no @\u200b-dash @\u200b42";
    assert.equal(escapeMentions(input), escaped);
    assert.equal(escapeMentions(escaped), escaped);
    const addresses = "x_@y.com x.@y.com x+@y.com";
    assert.equal(escapeMentions(addresses), addresses);
    assert.equal(stripHtmlComments("a<!-- hi\nthere -->b<!-- second -->c<!-- unclosed"), "abc");
    assert.equal(stripHtmlComments("<!<!-- x -->-- hidden"), "");
    assert.equal(sanitizeText("@<!-- hidden -->someone"), "@\u200bsomeone");
    assert.equal(truncateBytes("é😀z", 5), "é");
});

test("recognizes affirmative test or check claims and paths without counting links or email", () => {
    for (const value of ["Tests pass", "All tests passing", "All checks pass", "The checks are GREEN", "Passed all 6 tests", "0 tests failed", "all **tests** passed"]) {
        assert.equal(claimsTestsPass(value), true, value);
    }
    for (const value of ["Tests cover the fix", "checks are failing", "The patch creates a todo", "Added a passing case"]) {
        assert.equal(claimsTestsPass(value), false, value);
    }
    const prose = "E.g., use Node.js and Express.js with `server/src/store.js:20` and (store.js). See a@b.com or https://repo.example/a.js.";
    assert.deepEqual(pathsIn(prose, ["server/src/store.js"]), ["server/src/store.js", "store.js"]);
    assert.deepEqual(pathsIn(prose), ["server/src/store.js"]);
    assert.deepEqual(pathsIn("Use .github/actions/run.yml and docs/file-name.test.mjs."), [".github/actions/run.yml", "docs/file-name.test.mjs"]);
});
