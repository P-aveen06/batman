import { isDeepStrictEqual } from "node:util";
import { expandRepeats } from "./repeat.js";
import { mediaType } from "./schema.js";

const PLACEHOLDER = /{{([A-Za-z_]\w*)}}/g;
const WHOLE_PLACEHOLDER = /^{{([A-Za-z_]\w*)}}$/;
const MAX_RESPONSE_BYTES = 256 * 1024;
const REQUEST_TIMEOUT_MS = 5_000;

function getCapture(captures, name) {
    if (!captures.has(name)) {
        throw new Error(`No capture named ${name}.`);
    }
    return captures.get(name);
}

function expandBody(value, captures) {
    if (typeof value === "string") {
        const whole = WHOLE_PLACEHOLDER.exec(value);
        return whole ? getCapture(captures, whole[1]) : expandRepeats(value).replaceAll(PLACEHOLDER, (_, name) => String(getCapture(captures, name)));
    }
    if (Array.isArray(value)) {
        return value.map((item) => expandBody(item, captures));
    }
    if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandBody(item, captures)]));
    }
    return value;
}

function expandExpect(expect, captures) {
    return {
        ...expect,
        ...(expect.bodyMatches !== undefined && { bodyMatches: expandBody(expect.bodyMatches, captures) }),
        ...(expect.bodyEquals !== undefined && { bodyEquals: expandBody(expect.bodyEquals, captures) }),
        ...(expect.textHas !== undefined && { textHas: expect.textHas.map((part) => String(expandBody(part, captures))) }),
    };
}

function pickCapture(body, path) {
    const segments = path.replace(/^\$\.?/, "").replaceAll(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
    let current = body;
    for (const key of segments) {
        if (!hasKey(current, key)) {
            throw new Error(`Could not capture ${path} from the JSON body.`);
        }
        current = current[key];
    }
    if (current === undefined) {
        throw new Error(`Could not capture ${path} from the JSON body.`);
    }
    return current;
}

function hasKey(object, key) {
    return object !== null && typeof object === "object" && Object.hasOwn(object, key);
}

function canonicalJson(value) {
    if (Array.isArray(value)) {
        return `[${value.map(canonicalJson).join(",")}]`;
    }
    if (value !== null && typeof value === "object") {
        const entries = Object.keys(value).sort((a, b) => a.localeCompare(b))
            .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
        return `{${entries.join(",")}}`;
    }
    return typeof value === "number" ? String(value) : JSON.stringify(value);
}

function uniqueBy(body, key) {
    if (!Array.isArray(body) || !body.every((entry) => hasKey(entry, key))) {
        return false;
    }
    return new Set(body.map((entry) => canonicalJson(entry[key]))).size === body.length;
}

// In a list, bodyHas is about the items: every item needs the key. An empty list proves nothing, so it fails.
function missingKey(keys, body) {
    if (!Array.isArray(body)) {
        const key = keys.find((name) => !hasKey(body, name));
        return key === undefined ? null : `Expected the JSON body to have key ${key}.`;
    }
    if (keys.length > 0 && body.length === 0) {
        return `Expected the JSON body to have key ${keys[0]} in every item, but the list is empty.`;
    }
    for (const key of keys) {
        const index = body.findIndex((item) => Array.isArray(item) || !hasKey(item, key));
        if (index !== -1) {
            return `Expected the JSON body to have key ${key} in every item, but item ${index + 1} of ${body.length} doesn't have it.`;
        }
    }
    return null;
}

function matchesBody(expected, actual) {
    if (Array.isArray(expected)) {
        return Array.isArray(actual) && expected.length === actual.length &&
            expected.every((item, index) => matchesBody(item, actual[index]));
    }
    if (expected !== null && typeof expected === "object") {
        return actual !== null && typeof actual === "object" && !Array.isArray(actual) &&
            Object.entries(expected).every(([key, item]) => hasKey(actual, key) && matchesBody(item, actual[key]));
    }
    return expected === actual;
}

const JSON_ASSERTIONS = ["bodyHas", "bodyEquals", "bodyMatches", "bodyArrayUniqueBy"];

// Says what came back instead of JSON, so it is clear whether the app or the check is wrong.
function notJson(expect, { json, nonJson, contentType }) {
    const name = JSON_ASSERTIONS.find((key) => expect[key] !== undefined && !(key === "bodyHas" && expect.bodyHas.length === 0));
    if (name === undefined || json !== undefined || !nonJson) {
        return null;
    }
    return `Expected a JSON body for ${name}, but the answer is ${contentType || "text"}: ${JSON.stringify(nonJson)}`;
}

function verifyText(expect, { text, contentType }) {
    if (expect.contentType !== undefined && mediaType(expect.contentType) !== contentType) {
        return `Expected content type ${mediaType(expect.contentType)}, got ${contentType || "none"}.`;
    }
    const missing = (expect.textHas ?? []).find((part) => !text.includes(part));
    return missing === undefined ? null
        : `Expected the answer's text to have ${JSON.stringify(missing)}, but it is ${JSON.stringify(text.slice(0, 160))}.`;
}

function verify(expect, status, answer) {
    if (status !== expect.status) {
        return `Expected HTTP ${expect.status}, got ${status}.`;
    }
    return verifyText(expect, answer) ?? notJson(expect, answer) ?? verifyJson(expect, answer.json);
}

function verifyJson(expect, body) {
    const missing = missingKey(expect.bodyHas ?? [], body);
    if (missing !== null) {
        return missing;
    }
    if (expect.bodyEquals !== undefined && !isDeepStrictEqual(expect.bodyEquals, body)) {
        return "JSON body did not exactly match bodyEquals.";
    }
    if (expect.bodyMatches !== undefined && !matchesBody(expect.bodyMatches, body)) {
        return "JSON body did not match bodyMatches.";
    }
    if (expect.bodyArrayUniqueBy !== undefined && !uniqueBy(body, expect.bodyArrayUniqueBy)) {
        return `Expected a JSON array with unique ${expect.bodyArrayUniqueBy} values.`;
    }
    return null;
}

async function responseText(response) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body ?? []) {
        bytes += chunk.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) {
            throw new Error("Response exceeded the acceptance check size limit.");
        }
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
}

function parseResponse(text) {
    try {
        return { json: JSON.parse(text) };
    } catch {
        return { nonJson: text.slice(0, 160) };
    }
}

async function runStep(step, baseUrl, captures, requestTimeoutMs) {
    const request = { method: step.method, path: step.path };
    const signal = AbortSignal.timeout(requestTimeoutMs);
    let response;
    let text;
    let contentType;
    try {
        request.path = expandRepeats(step.path).replaceAll(PLACEHOLDER, (_, name) => encodeURIComponent(String(getCapture(captures, name))));
        const url = new URL(request.path, baseUrl);
        if (!request.path.startsWith("/") || url.origin !== new URL(baseUrl).origin) {
            throw new Error("Acceptance checks may only request the local app.");
        }
        const options = { method: step.method, redirect: "manual", signal };
        if (Object.hasOwn(step, "body")) {
            request.body = expandBody(step.body, captures);
            options.headers = { "content-type": "application/json" };
            options.body = JSON.stringify(request.body);
        }
        try {
            const received = await fetch(url, options);
            text = await responseText(received);
            contentType = mediaType(received.headers.get("content-type"));
            response = { status: received.status, ...parseResponse(text) };
        } catch (error) {
            const detail = signal.aborted ? `Request timed out after ${requestTimeoutMs} ms.` : error.message;
            return { request, response: null, passed: false, detail, runnerError: true };
        }
        const detail = verify(expandExpect(step.expect, captures), response.status, { ...response, text, contentType });
        if (detail !== null) {
            return { request, response, passed: false, assertionFailed: true, detail };
        }
        for (const [name, path] of Object.entries(step.capture ?? {})) {
            captures.set(name, pickCapture(response.json, path));
        }
        return { request, response, passed: true, detail: "Matched expectations." };
    } catch (error) {
        return { request, response: response ?? null, passed: false, detail: error.message };
    }
}

export async function runHttpCheck(check, baseUrl, { requestTimeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    const captures = new Map();
    const steps = [];
    const timeout = Math.min(requestTimeoutMs, REQUEST_TIMEOUT_MS);
    for (const step of check.steps) {
        const result = await runStep(step, baseUrl, captures, timeout);
        steps.push(result);
        if (!result.passed) {
            break;
        }
    }
    const last = steps.at(-1);
    return { id: check.id, type: check.type, passed: last?.passed ?? true, steps, ...(last?.runnerError && { error: last.detail }) };
}
