import {
    isModelStreamInterruptedError, isModelStreamStalledError, ModelProviderHttpError, transientModelErrorClass,
} from "@future-agi/omega-core";
import { modelProvider } from "./model.js";

const KINDS = new Set(["limit", "transient", "outage"]);
// The strongest kind wins: a usage limit outranks an outage, which outranks a transient failure.
const RANK = Object.freeze({ transient: 1, outage: 2, limit: 3 });
const MAX_DEPTH = 8;
// A refused 429 that asks for a short wait is retried; a longer wait is a usage limit.
const SHORT_WAIT_MS = 60_000;
const NETWORK_CODES = new Set(["ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ETIMEDOUT"]);
const isNetworkCode = (code) => NETWORK_CODES.has(code) || (typeof code === "string" && code.startsWith("UND_ERR_"));

const isObject = (value) => value !== null && typeof value === "object";

function rateLimitKind(error) {
    const shortWait = error.refused === true && Number.isFinite(error.retryAfterMs) && error.retryAfterMs <= SHORT_WAIT_MS;
    return shortWait ? "transient" : "limit";
}

function httpStatusKind(error) {
    const { status } = error;
    if (status === 402) return "limit";
    if (status === 429) return rateLimitKind(error);
    if (status === 408 || status === 409 || status >= 500) return "transient";
    if ([400, 401, 403, 404].includes(status)) return null;
    return transientModelErrorClass(error) === undefined ? null : "transient";
}

function isFetchNetworkError(error) {
    return error instanceof TypeError && error.message === "fetch failed" && isNetworkCode(error.cause?.code);
}

const isNested = (error) => error.cause !== undefined || Array.isArray(error.errors);

// The model provider, through Omega. Its errors carry no failureKind, so the kind is worked out from the error itself.
function inferredModelKind(error) {
    if (error instanceof ModelProviderHttpError) return httpStatusKind(error);
    if (isModelStreamStalledError(error) || isModelStreamInterruptedError(error) || isFetchNetworkError(error)) return "transient";
    // Omega reads the whole chain of causes, which would skip the depth limit and the source. The walk visits each cause itself.
    if (isNested(error)) return null;
    return transientModelErrorClass(error) === undefined ? null : "transient";
}

const WAIT_CODES = new Set(["network", "service_down"]);

// What a wait is for: a usage limit, a server that answered with an error, or a connection that failed.
function waitCode(kind, node) {
    if (kind === "limit") return "usage_limit";
    if (WAIT_CODES.has(node.waitCode)) return node.waitCode;
    return Number.isInteger(node.status) ? "service_down" : "network";
}

function details(kind, node, source) {
    const { retryAfterMs } = node;
    return { kind, source, retryAfterMs: Number.isFinite(retryAfterMs) ? retryAfterMs : undefined, code: waitCode(kind, node) };
}

// An error from one of our classes carries its own kind, and that is trusted as it is, even when it is null.
function classify(node) {
    if (Object.hasOwn(node, "failureKind")) {
        const source = typeof node.source === "string" ? node.source : null;
        return KINDS.has(node.failureKind) ? details(node.failureKind, node, source) : null;
    }
    const kind = inferredModelKind(node);
    return kind === null ? null : details(kind, node, modelProvider());
}

function nested(error) {
    return [error.cause, ...(Array.isArray(error.errors) ? error.errors : [])];
}

// Walks the error, its cause and its aggregate errors, each node once and no deeper than MAX_DEPTH.
export function failureDetail(error) {
    const seen = new Set();
    let best = null;
    const visit = (node, depth) => {
        if (!isObject(node) || seen.has(node) || depth > MAX_DEPTH) return;
        seen.add(node);
        const info = classify(node);
        if (info !== null && (best === null || RANK[info.kind] > RANK[best.kind])) best = info;
        for (const child of nested(node)) visit(child, depth + 1);
    };
    visit(error, 0);
    return best ?? { kind: null, source: null, retryAfterMs: undefined, code: undefined };
}

export function failureInfo(error) {
    const { kind, source, retryAfterMs } = failureDetail(error);
    return { kind, source, retryAfterMs };
}

export function failureKind(error) {
    return failureInfo(error).kind;
}
