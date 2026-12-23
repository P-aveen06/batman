import { chmodSync, mkdirSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { redactSecretsInText } from "@future-agi/omega-core";

export const DEFAULT_RETRY_DELAYS_MS = Object.freeze([5_000, 20_000, 60_000]);

function required(env, name) {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is required`);
    return value;
}

function integer(value, name, fallback, min = 1) {
    if (value === undefined) return fallback;
    const parsed = Number(value);
    if (!/^\d+$/u.test(value) || !Number.isSafeInteger(parsed) || parsed < min) {
        throw new Error(`${name} must be an integer >= ${min}`);
    }
    return parsed;
}

function readIntervals(env) {
    const retryEnv = "HARNESS_RETRY_DELAYS_MS";
    const delays = env[retryEnv]?.split(",").map((value) => integer(value.trim(), retryEnv, undefined, 0));
    return Object.freeze({
        claimMs: integer(env.HARNESS_CLAIM_MS, "HARNESS_CLAIM_MS", 5_000),
        heartbeatMs: integer(env.HARNESS_HEARTBEAT_MS, "HARNESS_HEARTBEAT_MS", 60_000),
        leaseGraceMs: integer(env.HARNESS_LEASE_GRACE_MS, "HARNESS_LEASE_GRACE_MS", 240_000),
        idleLogMs: integer(env.HARNESS_IDLE_LOG_MS, "HARNESS_IDLE_LOG_MS", 600_000),
        healthMs: integer(env.HEALTH_INTERVAL_MS, "HEALTH_INTERVAL_MS", 3_600_000),
        retryDelaysMs: delays ? Object.freeze(delays) : DEFAULT_RETRY_DELAYS_MS,
    });
}

export function trimBoardUrl(url) {
    return url.replace(/(?<!\/)\/+$/u, "");
}

const DEFAULT_REPO_URL = "https://github.com/P-aveen06/nightshift-todo-app";
const PRIVATE_ENV = new Set([
    "SONAR_TOKEN", "OPENCODE_API_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN", "GH_TOKEN", "HARNESS_TOKEN", "NIGHTSHIFT_GIT_TOKEN",
]);

export function subprocessEnv(env = process.env) {
    // Use the same name pattern as environmentSecrets, even for empty values.
    const secretName = /(?:^|_)(?:token|secret|password|api_key|access_key|private_key|auth)$/iu;
    return Object.fromEntries(Object.entries(env).filter(([name]) =>
        !PRIVATE_ENV.has(name.toUpperCase()) && !secretName.test(name)));
}

export function appEnv(dataDir, env = process.env) {
    const app = subprocessEnv(env);
    for (const name of Object.keys(app)) {
        if (/^(?:NODE_ENV|NPM_CONFIG_(?:OMIT|PRODUCTION|CACHE|LOGS_DIR))$/iu.test(name)) delete app[name];
    }
    const cache = resolve(dataDir, "npm-cache");
    const logs = join(cache, "_logs");
    // Deploy provisions both directories. Also support local runs with a fresh dataDir and a stricter umask.
    for (const dir of [cache, logs]) {
        if (mkdirSync(dir, { recursive: true, mode: 0o2770 }) !== undefined) chmodSync(dir, 0o2770);
    }
    return { ...app, npm_config_cache: cache, npm_config_logs_dir: logs };
}

export function repoName(repoUrl) {
    const parts = repoUrl.replace(/(?<!\/)\/+$/u, "").replace(/\.git$/u, "").split("/");
    return parts.slice(-2).join("/");
}

function readApp(env) {
    return Object.freeze({
        installCmd: env.HARNESS_APP_INSTALL_CMD ?? "npm ci",
        testCmd: env.HARNESS_APP_TEST_CMD || "npm test",
        buildCmd: env.HARNESS_APP_BUILD_CMD ?? "npm run build --workspace web",
        startCmd: env.HARNESS_APP_START_CMD || "npm start --workspace server",
        readyPath: env.HARNESS_APP_READY_PATH || "/",
    });
}

// The same rules as `git check-ref-format refs/heads/<name>`; Git re-checks every branch name it is given at run time.
const INVALID_REF_CHARS = /[\u0000-\u0020\u007f~^:?*\[\\]/u;

export function validBranchName(value) {
    return value.length > 0 && !INVALID_REF_CHARS.test(value) && !value.includes("..") && !value.includes("@{") &&
        value !== "@" && !value.includes("//") && !value.endsWith("/") && !value.endsWith(".") &&
        value.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

export function branchName(value, name) {
    if (!value.startsWith("agent/")) throw new Error(`${name} must start with agent/`);
    if (!validBranchName(value)) throw new Error(`${name} must be a valid Git branch`);
    return value;
}

// The Planner and the Builder run without a token limit. Omega needs a number for its budget, and no real run comes near this one.
const UNLIMITED_RUN_TOKENS = 10_000_000;

function readLimits(env) {
    return Object.freeze({
        maxRunTokens: integer(env.HARNESS_MAX_RUN_TOKENS, "HARNESS_MAX_RUN_TOKENS", 60_000),
        maxTurns: integer(env.HARNESS_MAX_TURNS, "HARNESS_MAX_TURNS", 6),
        maxToolCalls: integer(env.HARNESS_MAX_TOOL_CALLS, "HARNESS_MAX_TOOL_CALLS", 10, 0),
    });
}

export function readHarnessConfig(env = process.env) {
    const repoUrl = env.HARNESS_REPO_URL || DEFAULT_REPO_URL;
    const limits = readLimits(env);
    const buildLimits = Object.freeze({
        maxRunTokens: UNLIMITED_RUN_TOKENS, maxTurns: limits.maxTurns * 2, maxToolCalls: limits.maxToolCalls * 2,
    });
    return Object.freeze({
        repoUrl,
        repo: repoName(repoUrl),
        integrationBranch: branchName(env.INTEGRATION_BRANCH || "agent/integration", "INTEGRATION_BRANCH"),
        baseBranch: env.BASE_BRANCH || "main",
        githubToken: env.GITHUB_TOKEN?.trim(),
        sonar: Object.freeze({
            token: env.SONAR_TOKEN?.trim(), organization: env.SONAR_ORGANIZATION,
            projectKey: env.SONAR_PROJECT_KEY, baseUrl: env.SONAR_BASE_URL || "https://sonarqube.us",
        }),
        sonarPoll: Object.freeze({
            intervalMs: integer(env.SONAR_POLL_INTERVAL_MS, "SONAR_POLL_INTERVAL_MS", 30_000),
            timeoutMs: integer(env.SONAR_POLL_TIMEOUT_MS, "SONAR_POLL_TIMEOUT_MS", 1_800_000),
        }),
        app: readApp(env),
        dataDir: env.HARNESS_DATA_DIR || "/var/lib/nightshift",
        boardUrl: trimBoardUrl(required(env, "BOARD_URL")),
        token: required(env, "HARNESS_TOKEN"),
        holder: env.HOLDER || `${hostname()}:${process.pid}`,
        tirion: Object.freeze({
            bin: env.TIRION_BIN || "tirion",
            runAs: env.TIRION_RUN_AS || null,
            profile: env.TIRION_PROFILE || "chatgpt",
            model: env.TIRION_MODEL || "gpt-6-luna",
            reasoning: env.TIRION_REASONING || "medium",
            timeoutSeconds: integer(env.TIRION_TIMEOUT_S, "TIRION_TIMEOUT_S", 1500),
        }),
        intervals: readIntervals(env),
        limits,
        // Build's Planner and Builder get double the shared turns and tool calls. Gatekeeper and Shipper keep `limits`.
        buildLimits,
    });
}

export function environmentSecrets(env = process.env) {
    return Object.entries(env)
        .filter(([name, value]) => value && /(?:^|_)(?:token|secret|password|api_key|access_key|private_key|auth)$/iu.test(name))
        .map(([, value]) => value);
}

const MASK = "[redacted]";
// Header lines, from the header name to the end of the line.
const HEADER = /\b(?:authorization|cookie|set-cookie|x-lease-epoch)\s*[:=][^\r\n]*/giu;
// A PEM private key: from its BEGIN line to its END line, or the next 16,384 characters when no END line comes first.
// Masked here, not by Omega, whose key-body sweep reaches matching text anywhere and is not stable on a second pass.
const PEM_KEY = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----(?:[\s\S]{0,16384}?-----END (?:[A-Z ]+ )?PRIVATE KEY-----|[\s\S]{0,16384})/gu;
// Omega's `[REDACTED:<detector>]` marker, written for a secret in an assignment or on a command line.
const OMEGA_MARKER = /\[REDACTED:[^\]\r\n]*\]/gu;
export const SONAR_TOKEN = /\bsq[apu]_[a-f0-9]{40}\b/gu;
// A quoted value of 4+ characters after a credential name and `:` or `=`. The quotes are kept, and each may be
// backslash-escaped (JSON inside a JSON string). Each kind of quote has its own pattern, so a value may hold the other kind.
const QUOTED_DOUBLE = /((?:token|secret|password|api[_-]?key)\\?"?\s*[:=]\s*\\?")(?:\\[^"\r\n]|[^"\\\r\n]){4,}(\\?")/giu;
const QUOTED_SINGLE = /((?:token|secret|password|api[_-]?key)\\?'?\s*[:=]\s*\\?')(?:\\[^'\r\n]|[^'\\\r\n]){4,}(\\?')/giu;
// An unquoted value of 4+ characters with a digit. A value followed by `(`, `[` or `{` is code (a call or an index), so it stays.
const PLAIN = /((?:token|secret|password|api[_-]?key)\\?["']?\s*[:=]\s*)(?=[\w.+/=~-]*\d)[\w.+/=~-]{4,}(?![\w.+/=~(\[{-])/giu;
// Any Bearer value. Quotes, brackets and separators end it, so the JSON around it stays valid.
const BEARER = /(\bBearer[ \t]+)[^\s"'\\,;()[\]{}<>]+/giu;

export function safeText(value, secrets = []) {
    let text = value;
    for (const secret of secrets) {
        // Existing masks are skipped, so a short secret that spells part of MASK cannot re-mask one.
        if (secret) text = text.split(MASK).map((part) => part.replaceAll(secret, () => MASK)).join(MASK);
    }
    text = text.replace(PEM_KEY, MASK);
    text = text.replace(HEADER, MASK);
    text = redactSecretsInText(text).replace(OMEGA_MARKER, MASK);
    text = text.replace(SONAR_TOKEN, MASK);
    text = text.replace(QUOTED_DOUBLE, `$1${MASK}$2`);
    text = text.replace(QUOTED_SINGLE, `$1${MASK}$2`);
    text = text.replace(PLAIN, `$1${MASK}`);
    return text.replace(BEARER, `$1${MASK}`);
}

export function safeError(error, secrets = []) {
    const message = error instanceof Error ? error.message : error;
    if (typeof message !== "string") return "Unknown error";
    return safeText(message, secrets).replace(/\s+/gu, " ").trim() || "Unknown error";
}
