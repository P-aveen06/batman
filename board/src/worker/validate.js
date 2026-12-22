import { HttpError, nonBlank, text } from "./http.js";
import { isIso } from "./time.js";

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
export { nonBlank, text };
export const COLUMN_TYPES = ["feature", "bug", "chore"];
export const WAIT_CODES = ["usage_limit", "network", "service_down"];
export const BLOCKER_CODES = [
    "question", "retry_limit", "token_limit", "merge_conflict", "ci_setup", "sonar_timeout", "security_review",
    "too_many_findings", "unsure_check", "nothing_to_change", "credentials", "builder_failed", "repo_setup",
    "timed_out", "other",
];

export const limited = (max) => (value) => text(value) && value.length <= max;
export const boundedText = (max) => (value) => nonBlank(value) && value.trim().length <= max;
export const slug = (max) => (value) => text(value) && value.length <= max && SLUG.test(value);
export const repo = (value) => text(value) && value.length <= 200 && REPO.test(value);
export const oneOf = (values) => (value) => values.includes(value);
export const isoValue = (value) => isIso(value);
export const optionalFlag = (value) => value === undefined || typeof value === "boolean";
export const optionalNullable = (validate) => (value) => value === null || validate(value);

export function criteriaList(value) {
    return Array.isArray(value) && value.length <= 20 &&
        value.every((item) => nonBlank(item) && item.trim().length <= 500);
}

export const normalizeCriteria = (list = []) => list.map((item, index) => ({ id: `AC${index + 1}`, text: item.trim() }));

export const taskCount = (value) => Array.isArray(value) && value.length >= 1 && value.length <= 50;

export function validHttpUrl(value) {
    try {
        const { protocol } = new URL(value);
        return protocol === "https:" || protocol === "http:";
    } catch {
        return false;
    }
}

const linkItem = (link) => nonBlank(link?.label) && text(link?.url) && validHttpUrl(link.url);
export const links = (value) => Array.isArray(value) && value.length <= 5 && value.every(linkItem);

export function blockerInput(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) &&
        BLOCKER_CODES.includes(value.code) && boundedText(2000)(value.detail) &&
        (value.step === undefined || text(value.step)) &&
        (value.links === undefined || links(value.links));
}

export const waitInput = (value) => value !== null && typeof value === "object" &&
    WAIT_CODES.includes(value.code) && isIso(value.resume_at);

// Stored blockers keep only the fields the contract names.
export function normalizeBlocker(value) {
    if (!value) return null;
    const { code, detail, step, links: list } = value;
    return { code, detail: detail.trim(), step: step ?? null, links: list ?? [] };
}

export function pick(data, fields) {
    const result = {};
    for (const [name, validate] of Object.entries(fields)) {
        if (!validate(data[name])) throw new HttpError(400, `Invalid ${name}`);
        if (data[name] !== undefined) result[name] = data[name];
    }
    return result;
}

export const subtaskFields = {
    key: (value) => value === undefined || slug(60)(value),
    title: boundedText(200),
    description: (value) => value === undefined || limited(8000)(value),
    type: (value) => value === undefined || COLUMN_TYPES.includes(value),
    acceptance_criteria: (value) => value === undefined || criteriaList(value),
    out_of_scope: (value) => value === undefined || limited(8000)(value),
};

export function subtasks(value) {
    if (!taskCount(value)) throw new HttpError(400, "Invalid tasks");
    return value.map((subtask) => {
        if (!subtask || typeof subtask !== "object" || Array.isArray(subtask)) throw new HttpError(400, "Invalid tasks");
        return pick(subtask, subtaskFields);
    });
}
