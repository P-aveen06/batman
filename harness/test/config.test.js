import assert from "node:assert/strict";
import test from "node:test";
import { readHarnessConfig, safeText } from "../lib/config.js";

const env = { BOARD_URL: "http://127.0.0.1:1", HARNESS_TOKEN: "fixture-secret" };

test("build agents get double the shared limits, and both follow env overrides", () => {
    const config = readHarnessConfig(env);
    assert.deepEqual(config.limits, { maxRunTokens: 60_000, maxTurns: 6, maxToolCalls: 10 });
    assert.deepEqual(config.buildLimits, { maxRunTokens: 120_000, maxTurns: 12, maxToolCalls: 20 });
    assert.ok(Object.isFrozen(config.buildLimits));
    const overridden = readHarnessConfig({ ...env, HARNESS_MAX_RUN_TOKENS: "5000", HARNESS_MAX_TURNS: "4", HARNESS_MAX_TOOL_CALLS: "0" });
    assert.deepEqual(overridden.limits, { maxRunTokens: 5000, maxTurns: 4, maxToolCalls: 0 });
    assert.deepEqual(overridden.buildLimits, { maxRunTokens: 10_000, maxTurns: 8, maxToolCalls: 0 });
});

test("planner gets twice the build token budget, with the build turns and tool calls, and follows env overrides", () => {
    const config = readHarnessConfig(env);
    assert.deepEqual(config.plannerLimits, { maxRunTokens: 240_000, maxTurns: 12, maxToolCalls: 20 });
    assert.ok(Object.isFrozen(config.plannerLimits));
    const overridden = readHarnessConfig({ ...env, HARNESS_MAX_RUN_TOKENS: "5000", HARNESS_MAX_TURNS: "4", HARNESS_MAX_TOOL_CALLS: "0" });
    assert.deepEqual(overridden.plannerLimits, { maxRunTokens: 20_000, maxTurns: 8, maxToolCalls: 0 });
});

const MASK = "[redacted]";
// Fixtures are joined from parts, so no complete token or key appears in this file.
const GITHUB_TOKEN = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");
const SONAR_BODY = "0123456789abcdef0123456789abcdef01234567";
const [SONAR_ANALYSIS, SONAR_USER, SONAR_PROJECT] = ["sqa", "squ", "sqp"].map((prefix) => [prefix, SONAR_BODY].join("_"));
const PEM_BODY = "MIIEowIBAAKCAQEA7f3K9xQwZr2LmN8p";
const PEM_BEGIN = ["-----BEGIN", "RSA PRIVATE", "KEY-----"].join(" ");
const PEM_BLOCK = [PEM_BEGIN, PEM_BODY, ["-----END", "RSA PRIVATE", "KEY-----"].join(" ")].join("\n");

// Each case: the input, the exact output, and the values that must not survive masking.
const masked = [
    { name: "a GitHub token in a sentence", text: `Pushed with ${GITHUB_TOKEN} to origin`, hidden: [GITHUB_TOKEN], expected: `Pushed with ${MASK} to origin` },
    { name: "a PEM private key block", text: `Key:\n${PEM_BLOCK}\ndone`, hidden: [PEM_BODY], expected: `Key:\n${MASK}\ndone` },
    { name: "a PEM private key block with no END line", text: `Key:\n${PEM_BEGIN}\n${PEM_BODY}`, hidden: [PEM_BODY], expected: `Key:\n${MASK}` },
    { name: "a login in a URL", text: "Clone https://alice:hunter2pass@example.com/repo.git now", hidden: ["alice", "hunter2pass"], expected: `Clone https://${MASK}@example.com/repo.git now` },
    { name: "Sonar tokens with each prefix", text: `Scans: ${SONAR_ANALYSIS} ${SONAR_USER} ${SONAR_PROJECT}`, hidden: [SONAR_BODY], expected: `Scans: ${MASK} ${MASK} ${MASK}` },
    { name: "a quoted JSON password", text: `{"password": "hunter2pass"}`, hidden: ["hunter2pass"], expected: `{"password": "${MASK}"}` },
    { name: "a quoted password with an apostrophe", text: `{"password": "O'Brien99"}`, hidden: ["Brien99"], expected: `{"password": "${MASK}"}` },
    { name: "a quoted password with a JSON-escaped backslash", text: String.raw`{"password": "pa\\ss1"}`, hidden: ["ss1"], expected: `{"password": "${MASK}"}` },
    { name: "an escaped-quote JSON password", text: String.raw`{\"password\": \"hunter2pass\"}`, hidden: ["hunter2pass"], expected: String.raw`{\"password\": \"${MASK}\"}` },
    { name: "a Cookie line", text: "Cookie: sid=abc123\nnext line", hidden: ["abc123"], expected: `${MASK}\nnext line` },
    { name: "a Set-Cookie line", text: "Set-Cookie: sid=abc123; Path=/", hidden: ["abc123"], expected: MASK },
    { name: "an x-lease-epoch line", text: "x-lease-epoch=991", hidden: ["991"], expected: MASK },
    { name: "an Authorization line", text: "Authorization: Bearer abc123def", hidden: ["abc123def"], expected: MASK },
    { name: "a HARNESS_TOKEN assignment", text: "HARNESS_TOKEN=7f3a9c1e0b2d", hidden: ["7f3a9c1e0b2d"], expected: `HARNESS_TOKEN=${MASK}` },
    { name: "an x-api-key value", text: "x-api-key: 0a1b2c3d4e5f", hidden: ["0a1b2c3d4e5f"], expected: `x-api-key: ${MASK}` },
    { name: "a password assignment", text: "password=hunter2pass", hidden: ["hunter2pass"], expected: `password=${MASK}` },
    { name: "an unquoted token with a digit", text: "token: abc1234 next", hidden: ["abc1234"], expected: `token: ${MASK} next` },
    { name: "a short Bearer value", text: "Use Bearer abc1 to call", hidden: ["abc1"], expected: `Use Bearer ${MASK} to call` },
    { name: "a caller secret shorter than 8 characters", text: "login ok with k3y9 today", secrets: ["k3y9"], hidden: ["k3y9"], expected: `login ok with ${MASK} today` },
    { name: "a caller secret that spells part of the mask", text: "red and [redacted]", secrets: ["red"], expected: `${MASK} and ${MASK}` },
];

const ordinary = [
    "reset token: explain how it works",
    "Add token: string to the props",
    "maxRunTokens: 60000",
    "const token = readToken();",
    "const token = readToken2();",
];

// Masks once, then checks the exact output, that no hidden value is left, and that masking again changes nothing.
function assertMasked(text, expected, { secrets = [], hidden = [] } = {}) {
    const once = safeText(text, secrets);
    assert.equal(once, expected);
    for (const value of hidden) assert.ok(!once.includes(value), `${value} is still in the output`);
    assert.equal(safeText(once, secrets), once);
}

for (const { name, text, expected, ...options } of masked) {
    test(`masks ${name}`, () => assertMasked(text, expected, options));
}

for (const text of ordinary) {
    test(`leaves ordinary text unchanged: ${text}`, () => assertMasked(text, text));
}

test("a JSONL line stays parseable by JSON.parse after masking", () => {
    const line = JSON.stringify({ event: "retry", text: JSON.stringify({ password: "hunter2pass", note: "ok" }) });
    const once = safeText(line);
    assert.deepEqual(JSON.parse(once), { event: "retry", text: JSON.stringify({ password: MASK, note: "ok" }) });
    assert.ok(!once.includes("hunter2pass"));
    assert.equal(safeText(once), once);
});
