import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { checkProjects } from "../lib/check-projects.js";
import { readHarnessConfig } from "../lib/config.js";
import { assertProjectRepo, ProjectMismatchError, projectsFile, readProjects, UnknownProjectError } from "../lib/projects.js";

const exec = promisify(execFile);
const script = fileURLToPath(new URL("../lib/check-projects.js", import.meta.url));
const SECRET = "SECRET-VALUE-42";
const config = readHarnessConfig({
    BOARD_URL: "http://127.0.0.1:1", HARNESS_TOKEN: "fixture-harness-token", HARNESS_REPO_URL: "https://github.com/fixture/base",
    SONAR_ORGANIZATION: "env-org", SONAR_PROJECT_KEY: "env-key", BASE_BRANCH: "env-main", INTEGRATION_BRANCH: "agent/env",
});

const alpha = { id: "alpha", repoUrl: "https://github.com/owner/alpha", sonarProjectKey: "owner_alpha", sonarOrganization: "owner" };
const beta = {
    id: "beta", repoUrl: "https://github.com/owner/beta", sonarProjectKey: "owner_beta", sonarOrganization: "owner",
    baseBranch: "trunk", integrationBranch: "agent/beta", app: { testCmd: "npm run test:beta", readyPath: "/beta" },
};
const minimal = { id: "gamma", repoUrl: "https://github.com/owner/gamma.git", sonarProjectKey: "owner_gamma" };

// A folder the test removes afterwards, holding one file.
function fileWith(t, content, name = "projects.json") {
    const dir = mkdtempSync(join(tmpdir(), "nightshift-projects-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, name);
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
    return file;
}

const load = (t, content) => readProjects(config, { HARNESS_PROJECTS_FILE: fileWith(t, content) });

function rejection(t, content) {
    try {
        load(t, content);
    } catch (error) {
        return error.message;
    }
    assert.fail("The projects file was accepted");
}

test("reads projects in file order, and fills every optional field from the env settings", (t) => {
    const projects = load(t, { projects: [beta, minimal, alpha] });
    assert.deepEqual(projects.ids, ["beta", "gamma", "alpha"]);
    const gamma = projects.configFor("gamma");
    assert.equal(gamma.project, "gamma");
    assert.equal(gamma.repo, "owner/gamma");
    assert.equal(gamma.repoUrl, "https://github.com/owner/gamma.git");
    assert.equal(gamma.sonar.projectKey, "owner_gamma");
    assert.equal(gamma.sonar.organization, "env-org");
    assert.equal(gamma.sonar.baseUrl, config.sonar.baseUrl);
    assert.equal(gamma.baseBranch, "env-main");
    assert.equal(gamma.integrationBranch, "agent/env");
    assert.deepEqual(gamma.app, config.app);
    assert.equal(gamma.githubToken, config.githubToken);
    assert.equal(gamma.projectIsBase, false);
    assert.ok(Object.isFrozen(gamma) && Object.isFrozen(gamma.sonar) && Object.isFrozen(gamma.app));
    const betaConfig = projects.configFor("beta");
    assert.deepEqual([betaConfig.baseBranch, betaConfig.integrationBranch], ["trunk", "agent/beta"]);
    assert.deepEqual(betaConfig.app, { ...config.app, testCmd: "npm run test:beta", readyPath: "/beta" });
    assert.equal(config.repo, "fixture/base", "the env config is not changed");
    assert.equal(projects.configFor("alpha").sonar.organization, "owner");
});

test("a file with no project on the env repo gives an old board's card the env config, with no project", (t) => {
    const projects = load(t, { projects: [alpha] });
    assert.equal(projects.configFor(null), config);
    assert.equal(projects.configFor(undefined), config);
    assert.equal(config.project, undefined);
    assert.equal(config.projectIsBase, undefined);
    assert.throws(() => projects.configFor("missing"), UnknownProjectError);
});

test("a file with a project on the env repo gives an old board's card that project, with its id", (t) => {
    const projects = load(t, { projects: [alpha, { id: "todo-app", repoUrl: "https://github.com/FIXTURE/base.git", sonarProjectKey: "todo" }] });
    const todo = projects.configFor(null);
    assert.equal(todo.project, "todo-app");
    assert.equal(todo.projectIsBase, true);
    assert.equal(projects.configFor(undefined), todo);
    assert.equal(projects.configFor("alpha").projectIsBase, false);
});

test("without a projects file, only the env config exists, and without a repo any project id is unknown", () => {
    const projects = readProjects(config, {});
    assert.equal(projects.ids, null);
    assert.equal(projects.configFor(null), config);
    assert.equal(projects.configFor(undefined), config);
    assert.throws(() => projects.configFor("alpha"), UnknownProjectError);
});

test("without a projects file, a project id gets the env config with that id only when the board sent its repo", () => {
    const projects = readProjects(config, {});
    const card = projects.configFor("alpha", "fixture/base");
    assert.equal(card.project, "alpha");
    assert.equal(card.repo, config.repo);
    assert.equal(config.project, undefined, "the env config is not changed");
    assert.throws(() => projects.configFor("alpha", null), UnknownProjectError);
});

test("finds the projects file from HARNESS_PROJECTS_FILE, else from the systemd credentials folder", (t) => {
    const file = fileWith(t, { projects: [alpha] });
    assert.equal(projectsFile({ HARNESS_PROJECTS_FILE: "/etc/custom.json", CREDENTIALS_DIRECTORY: "/unused" }), "/etc/custom.json");
    const credentials = join(file, "..");
    assert.equal(projectsFile({ CREDENTIALS_DIRECTORY: credentials }), join(credentials, "projects.json"));
    assert.equal(projectsFile({ CREDENTIALS_DIRECTORY: join(credentials, "empty") }), null);
    assert.equal(projectsFile({}), null);
    assert.equal(projectsFile({ HARNESS_PROJECTS_FILE: "" }), null);
});

test("a projects file named in the environment must exist and be readable", (t) => {
    const missing = join(fileWith(t, "{}"), "..", "missing.json");
    assert.throws(() => readProjects(config, { HARNESS_PROJECTS_FILE: missing }), { message: /^Invalid projects file: cannot read / });
});

const parserErrors = [
    ["unparseable JSON that quotes the file", `{ "projects": [ "${SECRET}" `, /is not valid JSON/u],
    ["a top level that is not an object", "[]", /top level must be an object/u],
    ["an unknown top-level key", { projects: [alpha], notes: SECRET }, /top level: unknown key "notes"/u],
    ["an empty project list", { projects: [] }, /must be a list with at least one project/u],
    ["a project that is not an object", { projects: [SECRET] }, /projects\[0\] must be an object/u],
    ["a missing id", { projects: [{ ...alpha, id: undefined }] }, /projects\[0\]: id must be 1 to 63/u],
    ["an id that is not a slug", { projects: [{ ...alpha, id: `Bad_${SECRET}` }] }, /projects\[0\]: id must be 1 to 63/u],
    ["an id longer than 63 characters", { projects: [{ ...alpha, id: "a".repeat(64) }] }, /projects\[0\]: id must be 1 to 63/u],
    ["an unknown project key", { projects: [{ ...alpha, token: SECRET }] }, /project "alpha": unknown key "token"/u],
    ["a repo URL that is an SSH URL", { projects: [{ ...alpha, repoUrl: "ssh://git@github.com/owner/alpha" }] }, /repoUrl must be https/u],
    ["a repo URL with user info", { projects: [{ ...alpha, repoUrl: `https://user:${SECRET}@github.com/owner/alpha` }] }, /repoUrl must be/u],
    ["a repo URL with a query", { projects: [{ ...alpha, repoUrl: `https://github.com/owner/alpha?token=${SECRET}` }] }, /repoUrl must be/u],
    ["a repo URL with a hash", { projects: [{ ...alpha, repoUrl: `https://github.com/owner/alpha#${SECRET}` }] }, /repoUrl must be/u],
    ["a repo URL with a trailing slash", { projects: [{ ...alpha, repoUrl: "https://github.com/owner/alpha/" }] }, /repoUrl must be/u],
    ["a repo URL on another host", { projects: [{ ...alpha, repoUrl: "https://gitlab.com/owner/alpha" }] }, /repoUrl must be/u],
    ["a repo URL with a dot as the name", { projects: [{ ...alpha, repoUrl: "https://github.com/owner/.." }] }, /repoUrl must be/u],
    ["a missing Sonar project key", { projects: [{ ...alpha, sonarProjectKey: undefined }] }, /project "alpha": sonarProjectKey must be a non-empty string/u],
    ["an empty Sonar organization", { projects: [{ ...alpha, sonarOrganization: "" }] }, /sonarOrganization must be a non-empty string/u],
    ["a base branch that is not a valid Git branch", { projects: [{ ...alpha, baseBranch: "bad..name" }] }, /baseBranch must be a valid Git branch/u],
    ["an integration branch outside agent/", { projects: [{ ...alpha, integrationBranch: "main" }] }, /integrationBranch must start with agent\//u],
    ["an integration branch that is not a valid Git branch", { projects: [{ ...alpha, integrationBranch: "agent/bad name" }] }, /integrationBranch must be a valid Git branch/u],
    ["an integration branch that is not a string", { projects: [{ ...alpha, integrationBranch: 5 }] }, /integrationBranch must be a string/u],
    ["a base and integration branch that are the same", { projects: [{ ...alpha, baseBranch: "agent/x", integrationBranch: "agent/x" }] }, /baseBranch and integrationBranch must differ/u],
    ["an app command that is not a string", { projects: [{ ...alpha, app: { testCmd: 5 } }] }, /app\.testCmd must be a string/u],
    ["an empty test command", { projects: [{ ...alpha, app: { testCmd: "" } }] }, /app\.testCmd must not be empty/u],
    ["an empty start command", { projects: [{ ...alpha, app: { startCmd: "" } }] }, /app\.startCmd must not be empty/u],
    ["an unknown app key", { projects: [{ ...alpha, app: { deployCmd: SECRET } }] }, /app: unknown key "deployCmd"/u],
    ["an app that is not an object", { projects: [{ ...alpha, app: SECRET }] }, /app must be an object/u],
    ["a duplicate id", { projects: [alpha, { ...beta, id: "alpha" }] }, /projects\[1\]: duplicate id "alpha"/u],
    ["a duplicate repo, with other casing and a .git suffix", { projects: [alpha, { ...beta, repoUrl: "https://github.com/OWNER/alpha.git" }] }, /projects\[1\]: repo is already used by projects\[0\]/u],
];

for (const [name, content, pattern] of parserErrors) {
    test(`rejects ${name}, names the project or index and field, and never prints a value`, (t) => {
        const message = rejection(t, content);
        assert.match(message, pattern);
        assert.ok(message.startsWith("Invalid projects file: "), message);
        assert.ok(!message.includes(SECRET), "a value from the file reached the error");
    });
}

test("checks a project's repo case-insensitively and accepts a repo with a .git suffix", (t) => {
    const gamma = load(t, { projects: [minimal] }).configFor("gamma");
    assert.doesNotThrow(() => assertProjectRepo(gamma, "OWNER/Gamma"));
    assert.doesNotThrow(() => assertProjectRepo(gamma, undefined));
    assert.doesNotThrow(() => assertProjectRepo(gamma, null));
    assert.throws(() => assertProjectRepo(gamma, "owner/alpha"), ProjectMismatchError);
});

test("the install check validates a file with the harness parser", (t) => {
    assert.equal(checkProjects(fileWith(t, { projects: [alpha, beta] })), "Projects file is valid: 2 project(s).");
    assert.throws(() => checkProjects(fileWith(t, { projects: [] })), /must be a list with at least one project/u);
});

async function runCheck(...args) {
    try {
        const { stdout } = await exec(process.execPath, [script, ...args]);
        return { code: 0, stdout, stderr: "" };
    } catch (error) {
        return { code: error.code, stdout: error.stdout, stderr: error.stderr };
    }
}

test("check-projects.js exits 0 for a valid file, 1 with the message for a broken one, and 1 with usage when no file is given", async (t) => {
    const good = await runCheck(fileWith(t, { projects: [minimal] }));
    assert.deepEqual(good, { code: 0, stdout: "Projects file is valid: 1 project(s).\n", stderr: "" });
    const broken = await runCheck(fileWith(t, { projects: [{ ...alpha, token: SECRET }] }));
    assert.equal(broken.code, 1);
    assert.match(broken.stderr, /Invalid projects file: project "alpha": unknown key "token"/u);
    assert.ok(!broken.stderr.includes(SECRET));
    const usage = await runCheck();
    assert.equal(usage.code, 1);
    assert.match(usage.stderr, /Usage: check-projects\.js/u);
});
