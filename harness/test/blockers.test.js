import assert from "node:assert/strict";
import test from "node:test";
import { OmegaSpendBudgetExceededError } from "@future-agi/omega-core";
import { BLOCKER_CODES, BlockedError, blockerFor, cleanBlocker, isTokenLimit, pullLinks } from "../lib/blockers.js";
import { IntegrationConflictError } from "../lib/git.js";
import { CommandTimeoutError } from "../lib/run-shell.js";
import { TirionFailedError } from "../lib/tirion.js";

const pr = "https://github.example/pull/7";
const tokenLimit = () => new OmegaSpendBudgetExceededError({ dimension: "tokens", reason: "Token budget exhausted", limit: 10, projected: 12 });
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

test("the blocker codes are the fifteen the board shows", () => {
    const expected = ["question", "retry_limit", "token_limit", "merge_conflict", "ci_setup", "sonar_timeout", "security_review",
        "too_many_findings", "unsure_check", "nothing_to_change", "credentials", "builder_failed", "repo_setup", "timed_out", "other"];
    assert.deepEqual([...BLOCKER_CODES].sort(), [...expected].sort());
});

test("a blocked error carries its code, step and links into the blocker", () => {
    const error = new BlockedError("token_limit", "token_limit", "07-fix-brief", pullLinks(pr));
    assert.equal(error.name, "BlockedError");
    assert.deepEqual(cleanBlocker(blockerFor(error), "token_limit", []), {
        code: "token_limit", detail: "token_limit", step: "07-fix-brief", links: [{ label: "Pull request", url: pr }],
    });
});

test("an error that implies a code maps to it, and one that implies none stays unclassified", () => {
    assert.deepEqual(blockerFor(new IntegrationConflictError()), { code: "merge_conflict" });
    assert.deepEqual(blockerFor(new CommandTimeoutError("Dependency install", 200)), { code: "timed_out" });
    assert.deepEqual(blockerFor(tokenLimit()), { code: "token_limit" });
    assert.deepEqual(blockerFor(httpError(401)), { code: "credentials" });
    assert.deepEqual(blockerFor(httpError(403)), { code: "credentials" });
    assert.equal(blockerFor(httpError(500)), undefined);
    assert.equal(blockerFor(new Error("model down")), undefined);
    assert.equal(blockerFor(undefined), undefined);
});

test("only a refusal of the token budget counts as a token limit", () => {
    assert.equal(isTokenLimit(tokenLimit()), true);
    assert.equal(isTokenLimit(new OmegaSpendBudgetExceededError({ dimension: "usd", reason: "Spend budget exhausted" })), false);
    assert.equal(isTokenLimit(new Error("tokens")), false);
});

test("a pull request link is labelled, and no URL means no links", () => {
    assert.deepEqual(pullLinks(pr), [{ label: "Pull request", url: pr }]);
    assert.deepEqual([pullLinks(undefined), pullLinks("")], [[], []]);
});

test("a failed card without a blocker is other, with its remarks as the detail", () => {
    assert.deepEqual(cleanBlocker(undefined, "Boom", []), { code: "other", detail: "Boom" });
    assert.deepEqual(cleanBlocker(undefined, undefined, []), { code: "other", detail: "" });
    assert.deepEqual(cleanBlocker({ code: "made_up", detail: "Odd" }, "Boom", []), { code: "other", detail: "Odd" });
    assert.deepEqual(cleanBlocker({ code: "question" }, "Clarify", []), { code: "question", detail: "Clarify" });
});

test("the detail and links are scrubbed, the detail is cut at 1,000 characters, and only web links remain", () => {
    const blocker = {
        code: "ci_setup", detail: `token ghp_secret ${"界".repeat(1200)}`, step: "04-wait-analysis ghp_secret",
        links: [
            { label: "Pull request ghp_secret", url: "https://github.example/ghp_secret/pull/7" },
            { label: "Script", url: "javascript:alert(1)" },
            { label: "Local", url: "ftp://github.example/pull/7" },
            { url: "https://github.example/pull/8" },
        ],
    };
    const result = cleanBlocker(blocker, "remarks", ["ghp_secret"]);
    assert.equal(Array.from(result.detail).length, 1000);
    assert.ok(result.detail.startsWith("token [redacted] "));
    assert.equal(result.step, "04-wait-analysis [redacted]");
    assert.deepEqual(result.links, [
        { label: "Pull request [redacted]", url: "https://github.example/[redacted]/pull/7" },
        { label: "", url: "https://github.example/pull/8" },
    ]);
});

test("a blocker without a step or links carries neither key", () => {
    const result = cleanBlocker({ code: "credentials" }, "GITHUB_TOKEN is required", []);
    assert.deepEqual(result, { code: "credentials", detail: "GITHUB_TOKEN is required" });
    assert.deepEqual(Object.keys(cleanBlocker({ code: "ci_setup", links: [{ label: "x", url: "javascript:void(0)" }] }, "r", [])), ["code", "detail"]);
});

test("a Tirion run that stopped its step is builder_failed at that step, and a blocker that the error carries wins", () => {
    const stopped = new TirionFailedError("Tirion did not complete successfully (timed_out)", { step: "03-run-tirion" });
    assert.deepEqual(blockerFor(stopped), { code: "builder_failed", step: "03-run-tirion" });
    const replaced = Object.assign(new Error("replacement"), { blocker: { code: "token_limit", step: "02-plan" } });
    assert.deepEqual(blockerFor(replaced), { code: "token_limit", step: "02-plan" });
});
