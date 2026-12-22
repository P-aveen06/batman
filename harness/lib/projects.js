import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { branchName, repoName, validBranchName } from "./config.js";

const TOP_KEYS = ["projects"];
const PROJECT_KEYS = ["id", "repoUrl", "sonarProjectKey", "sonarOrganization", "baseBranch", "integrationBranch", "app"];
const APP_KEYS = ["installCmd", "testCmd", "buildCmd", "startCmd", "readyPath"];
// An empty test command would pass without running anything, and an empty start command or ready path cannot work.
// An empty install or build command means "skip", as it does for the environment settings.
const NON_EMPTY_APP_KEYS = ["testCmd", "startCmd", "readyPath"];
const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,62}$/u;
// The owner and the name cannot start with a dot. Only a .git suffix may follow the name.
const REPO_URL = /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]*\/\w[\w.-]*?(?:\.git)?$/u;

export class UnknownProjectError extends Error {
    constructor() {
        super("Unknown project");
        this.name = "UnknownProjectError";
    }
}

export class ProjectMismatchError extends Error {
    constructor() {
        super("The board and the project disagree about the repo");
        this.name = "ProjectMismatchError";
    }
}

// Messages name the project id or index and the field, never a value from the file.
const invalid = (detail) => new Error(`Invalid projects file: ${detail}`);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isProjectId = (value) => typeof value === "string" && PROJECT_ID.test(value);
const isNone = (id) => id === undefined || id === null;

export function projectsFile(env = process.env) {
    if (env.HARNESS_PROJECTS_FILE) return env.HARNESS_PROJECTS_FILE;
    if (!env.CREDENTIALS_DIRECTORY) return null;
    const file = join(env.CREDENTIALS_DIRECTORY, "projects.json");
    return existsSync(file) ? file : null;
}

function readJson(file) {
    let text;
    try {
        text = readFileSync(file, "utf8");
    } catch {
        throw invalid(`cannot read ${file}`);
    }
    try {
        return JSON.parse(text);
    } catch {
        // The parser's own message can quote part of the file, so it is not repeated.
        throw invalid(`${file} is not valid JSON`);
    }
}

function checkKeys(value, allowed, prefix) {
    const unknown = Object.keys(value).find((key) => !allowed.includes(key));
    if (unknown !== undefined) throw invalid(`${prefix}: unknown key "${unknown}"`);
}

function requiredString(value, label, field) {
    if (typeof value !== "string" || value.trim() === "") throw invalid(`${label}: ${field} must be a non-empty string`);
    return value;
}

function optionalString(value, label, field) {
    return value === undefined ? undefined : requiredString(value, label, field);
}

function repoUrlOf(value, label) {
    if (typeof value !== "string" || !REPO_URL.test(value)) {
        throw invalid(`${label}: repoUrl must be https://github.com/<owner>/<name>, with an optional .git`);
    }
    return value;
}

function baseBranchOf(value, label) {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !validBranchName(value)) throw invalid(`${label}: baseBranch must be a valid Git branch`);
    return value;
}

function integrationBranchOf(value, label) {
    if (value === undefined) return undefined;
    if (typeof value !== "string") throw invalid(`${label}: integrationBranch must be a string`);
    try {
        return branchName(value, "integrationBranch");
    } catch (error) {
        throw invalid(`${label}: ${error.message}`);
    }
}

function appOf(value, label) {
    if (value === undefined) return {};
    if (!isObject(value)) throw invalid(`${label}: app must be an object`);
    checkKeys(value, APP_KEYS, `${label}: app`);
    for (const [key, text] of Object.entries(value)) {
        if (typeof text !== "string") throw invalid(`${label}: app.${key} must be a string`);
        if (text === "" && NON_EMPTY_APP_KEYS.includes(key)) throw invalid(`${label}: app.${key} must not be empty`);
    }
    return value;
}

function checkBranches(entry, config, label) {
    const base = entry.baseBranch ?? config.baseBranch;
    const integration = entry.integrationBranch ?? config.integrationBranch;
    if (base === integration) throw invalid(`${label}: baseBranch and integrationBranch must differ`);
}

function projectLabel(raw, index) {
    return isProjectId(raw.id) ? `project "${raw.id}"` : `projects[${index}]`;
}

function parseProject(config, raw, index) {
    if (!isObject(raw)) throw invalid(`projects[${index}] must be an object`);
    const label = projectLabel(raw, index);
    checkKeys(raw, PROJECT_KEYS, label);
    if (!isProjectId(raw.id)) {
        throw invalid(`${label}: id must be 1 to 63 lowercase letters, digits or hyphens, starting with a letter or digit`);
    }
    const repoUrl = repoUrlOf(raw.repoUrl, label);
    const entry = {
        id: raw.id,
        repoUrl,
        repo: repoName(repoUrl),
        sonarProjectKey: requiredString(raw.sonarProjectKey, label, "sonarProjectKey"),
        sonarOrganization: optionalString(raw.sonarOrganization, label, "sonarOrganization"),
        baseBranch: baseBranchOf(raw.baseBranch, label),
        integrationBranch: integrationBranchOf(raw.integrationBranch, label),
        app: appOf(raw.app, label),
    };
    checkBranches(entry, config, label);
    return entry;
}

function checkUnique(entries) {
    const ids = new Set();
    const repos = new Map();
    entries.forEach(({ id, repo }, index) => {
        if (ids.has(id)) throw invalid(`projects[${index}]: duplicate id "${id}"`);
        const key = repo.toLowerCase();
        if (repos.has(key)) throw invalid(`projects[${index}]: repo is already used by projects[${repos.get(key)}]`);
        ids.add(id);
        repos.set(key, index);
    });
}

function parseFile(config, root) {
    if (!isObject(root)) throw invalid("top level must be an object");
    checkKeys(root, TOP_KEYS, "top level");
    if (!Array.isArray(root.projects) || root.projects.length === 0) {
        throw invalid("projects must be a list with at least one project");
    }
    const entries = root.projects.map((raw, index) => parseProject(config, raw, index));
    checkUnique(entries);
    return entries;
}

// The harness settings for one project: the env settings, with this project's repo, Sonar project and app values.
function projectConfig(base, entry) {
    const { id, repoUrl, repo, sonarProjectKey, sonarOrganization, baseBranch, integrationBranch, app } = entry;
    return Object.freeze({
        ...base, repoUrl, repo, project: id,
        projectIsBase: repo.toLowerCase() === base.repo.toLowerCase(),
        baseBranch: baseBranch ?? base.baseBranch,
        integrationBranch: integrationBranch ?? base.integrationBranch,
        sonar: Object.freeze({
            ...base.sonar, projectKey: sonarProjectKey, organization: sonarOrganization ?? base.sonar.organization,
        }),
        app: Object.freeze({ ...base.app, ...app }),
    });
}

// Without a file the env repo is the only repo. A project id needs the repo the board sent, and the dispatcher checks it.
function withoutFile(base) {
    return Object.freeze({
        ids: null,
        configFor(id, repo) {
            if (isNone(id)) return base;
            if (isNone(repo)) throw new UnknownProjectError();
            return Object.freeze({ ...base, project: id });
        },
    });
}

function withFile(base, entries) {
    const configs = new Map(entries.map((entry) => [entry.id, projectConfig(base, entry)]));
    const shared = [...configs.values()].find(({ projectIsBase }) => projectIsBase);
    return Object.freeze({
        ids: Object.freeze(entries.map(({ id }) => id)),
        // A card from an old board has no project. It gets the project whose repo is the env repo, if one is listed.
        configFor(id) {
            if (isNone(id)) return shared ?? base;
            if (!configs.has(id)) throw new UnknownProjectError();
            return configs.get(id);
        },
    });
}

export function readProjects(config, env = process.env) {
    const file = projectsFile(env);
    if (file === null) return withoutFile(config);
    return withFile(config, parseFile(config, readJson(file)));
}

export function assertProjectRepo(config, repo) {
    if (repo === undefined || repo === null) return;
    if (String(repo).toLowerCase() !== config.repo.toLowerCase()) throw new ProjectMismatchError();
}
