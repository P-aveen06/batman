import assert from "node:assert/strict";
import { test } from "node:test";
import { createSecretScan } from "../lib/secret-scan.js";

// Secret-shaped values are assembled from parts, so that no literal in this file looks like a credential.
const github = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");
const sonar = ["squ", "0123456789abcdef0123456789abcdef01234567"].join("_");
const password = ["Xy7pQ2mZ9", "rT4vW8k"].join("");
const credentialUrl = ["https://user", "pw-example-1@host.example.test/x"].join(":");
const pemBegin = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
const pemEnd = ["-----END", "PRIVATE KEY-----"].join(" ");
const known = "harness-secret-42";
const scan = createSecretScan([known]);

// A new file whose single hunk adds `rows`, starting at line `start`.
function added(file, start, rows) {
    return [`diff --git a/${file} b/${file}`, "new file mode 100644", "--- /dev/null", `+++ b/${file}`,
        `@@ -0,0 +${start},${rows.length} @@`, ...rows.map((row) => `+${row}`)].join("\n");
}

test("each rule reports its file, line and whether it blocks", () => {
    const cases = [
        ["secret.github-token", `const sample = "${github}";`, true],
        ["secret.sonar-token", `const sample = "${sonar}";`, true],
        ["secret.harness-credential", `const sample = "${known}";`, true],
        ["secret.assigned-value", `const password = "${password}";`, false],
        ["secret.basic-auth-url", `fetch("${credentialUrl}");`, false],
    ];
    for (const [rule, row, block] of cases) {
        assert.deepEqual(scan(added("src/app.js", 7, ["const ok = 1;", row])), [{ rule, file: "src/app.js", line: 8, block }]);
    }
});

test("other provider shapes are strong rules too", () => {
    const shapes = [
        ["secret.aws-access-key-id", ["AKIA", "IOSFODNN7EXAMPLE"].join("")],
        ["secret.gcp-api-key", ["AIza", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R"].join("")],
        ["secret.stripe-key", ["sk", "live", "a1B2c3D4e5F6g7H8i9J0"].join("_")],
        ["secret.slack-token", ["xoxb", "1234567890-abcdefghij"].join("-")],
        ["secret.anthropic-key", ["sk", "ant", "a1B2c3D4e5F6g7H8i9J0"].join("-")],
        ["secret.openai-key", ["sk", "proj", "a1B2c3D4e5F6g7H8i9J0"].join("-")],
        ["secret.groq-key", ["gsk", "a1B2c3D4e5F6g7H8i9J0"].join("_")],
        ["secret.xai-key", ["xai", "a1B2c3D4e5F6g7H8i9J0"].join("-")],
        ["secret.huggingface-token", ["hf", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5"].join("_")],
        ["secret.jwt", ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "c2lnbmF0dXJlMTIzNDU"].join(".")],
    ];
    for (const [rule, value] of shapes) {
        assert.deepEqual(scan(added("keys.js", 1, [`const sample = "${value}";`])), [{ rule, file: "keys.js", line: 1, block: true }], rule);
    }
});

test("a private key over several added rows is one finding at its BEGIN line", () => {
    const rows = ["const x = 1;", pemBegin, "MIIBVgIBADANBgkqhkiG9w0BAQEFAASC", "AAAAAAAAAAAAAAAA", pemEnd];
    assert.deepEqual(scan(added("keys.txt", 3, rows)), [{ rule: "secret.pem-private-key", file: "keys.txt", line: 4, block: true }]);
});

test("removed rows and context rows are not scanned, and line numbers still count context", () => {
    const patch = [
        "diff --git a/src/app.js b/src/app.js", "--- a/src/app.js", "+++ b/src/app.js",
        "@@ -1,3 +1,4 @@",
        ` const context = "${github}";`,
        `-const old = "${sonar}";`,
        "+const sample = \"clean\";",
        ` const after = "${known}";`,
        `+const sample = "${github}";`,
    ].join("\n");
    assert.deepEqual(scan(patch), [{ rule: "secret.github-token", file: "src/app.js", line: 4, block: true }]);
    assert.deepEqual(scan(`@@ -1,1 +0,0 @@\n-const sample = "${github}";\n`), []);
});

test("git's tab after a file name with spaces is not part of the name", () => {
    const patch = ["diff --git a/my file.js b/my file.js", "--- /dev/null", "+++ b/my file.js\t", "@@ -0,0 +1,1 @@", `+const sample = "${github}";`].join("\n");
    assert.deepEqual(scan(patch), [{ rule: "secret.github-token", file: "my file.js", line: 1, block: true }]);
});

test("an added row that starts with '++ ' stays in its file", () => {
    const patch = [
        "diff --git a/src/a.js b/src/a.js", "--- a/src/a.js", "+++ b/src/a.js",
        "@@ -1,0 +2,2 @@", "+++ b/other.js", `+++ const sample = "${github}";`,
    ].join("\n");
    assert.deepEqual(scan(patch), [{ rule: "secret.github-token", file: "src/a.js", line: 3, block: true }]);
});

test("findings name the file and line of each hunk in each file", () => {
    const patch = [
        added("one.js", 1, [`const a = "${github}";`]),
        added("two.js", 3, ["const b = 1;", `const c = "${sonar}";`]),
        "@@ -9,0 +10,1 @@", `+const d = "${known}";`, "",
    ].join("\n");
    assert.deepEqual(scan(patch), [
        { rule: "secret.github-token", file: "one.js", line: 1, block: true },
        { rule: "secret.sonar-token", file: "two.js", line: 4, block: true },
        { rule: "secret.harness-credential", file: "two.js", line: 10, block: true },
    ]);
});

test("known secrets shorter than 8 characters are ignored, and every occurrence of a longer one is found", () => {
    const short = createSecretScan(["abc1234", undefined, null, 42, "abc12345"]);
    assert.deepEqual(short(added("c.txt", 1, ["abc1234 only"])), []);
    assert.deepEqual(short(added("c.txt", 1, ["abc12345", "plain", "the abc12345 again"])), [
        { rule: "secret.harness-credential", file: "c.txt", line: 1, block: true },
        { rule: "secret.harness-credential", file: "c.txt", line: 3, block: true },
    ]);
});

test("duplicates on one line are reported once, and the same secret on two lines twice", () => {
    const pair = `const pair = ["${github}", "${github}"];`;
    assert.deepEqual(scan(added("dup.js", 5, [pair, pair])), [
        { rule: "secret.github-token", file: "dup.js", line: 5, block: true },
        { rule: "secret.github-token", file: "dup.js", line: 6, block: true },
    ]);
});

test("findings never carry the secret, a preview or any matched text", () => {
    const findings = scan(added("s.js", 1, [`const k = "${github}";`, `const h = "${known}";`, `const s = "${sonar}";`]));
    const text = JSON.stringify(findings);
    assert.equal(findings.length, 3);
    for (const value of [github, known, sonar, github.slice(0, 8)]) assert.ok(!text.includes(value));
    assert.deepEqual(scan(""), []);
    assert.deepEqual(scan(added("clean.js", 1, ["const ok = true;"])), []);
});
