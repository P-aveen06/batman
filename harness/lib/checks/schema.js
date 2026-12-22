import { validateAgainstSchema } from "@future-agi/omega-core";
import { fillerError, repeatError, repeatsIn, withoutRepeats } from "./repeat.js";

export const text = { type: "string", minLength: 1 };
const LOCAL_PATH = /^\/(?!\/)[^\\\s#]*$/u;
const TOP_LEVEL_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/u;
const CAPTURE_REFERENCE = /\{\{([A-Za-z_]\w*)\}\}/gu;
const CAPTURE_SYNTAX_ERROR = "Use {{name}} to reference a capture from an earlier step.";
export const objectSchema = (properties, required = Object.keys(properties)) => ({
    type: "object", properties, required, additionalProperties: false,
});
export const arraySchema = (items, bounds = {}) => ({ type: "array", items, ...bounds });

function dataObject(pattern, value) {
    return { type: "object", patternProperties: { [pattern]: value }, additionalProperties: false };
}

const expect = objectSchema({
    status: { type: "integer", minimum: 200, maximum: 599 },
    // Leave key format validation to validateChecks so the repair gets a contextual error.
    bodyHas: arraySchema({ type: "string" }, { description: "top-level key names only, e.g. \"error\"; in a list, every item needs them; use bodyMatches to assert a value" }),
    bodyEquals: dataObject("^", {}),
    bodyMatches: {},
    bodyArrayUniqueBy: text,
}, ["status"]);

const capturePath = { ...text, pattern: "^(?:\\$|\\$?\\.[\\w-]+|[\\w-]+)(?:(?:\\.[\\w-]+)|(?:\\[\\d+\\]))*$" };
const httpStep = objectSchema({
    method: { enum: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] },
    // Check the path format alongside templates so both errors can name the check and step.
    path: { ...text, description: "A local HTTP path starting with /." },
    body: {},
    expect,
    capture: dataObject("^[A-Za-z_][A-Za-z0-9_]*$", capturePath),
}, ["method", "path", "expect"]);

const uiAction = (action, properties) => objectSchema({ action: { const: action }, ...properties });
const uiStep = { anyOf: [
    uiAction("goto", { path: { ...text, pattern: LOCAL_PATH.source } }),
    uiAction("fill", { label: text, value: { type: "string" } }),
    uiAction("click", { role: text, name: text }),
    uiAction("expectText", { text }),
    uiAction("expectNoText", { text }),
    uiAction("reload"),
] };

const checkSchema = (type, step) => objectSchema({
    id: { type: "string", pattern: "^AC[1-9]\\d*$" },
    title: text,
    type: { const: type },
    purpose: { enum: ["reproduces", "regression"] },
    steps: arraySchema(step, { minItems: 1 }),
});

export const acceptanceChecksSchema = arraySchema({ anyOf: [checkSchema("http", httpStep), checkSchema("ui", uiStep)] }, {
    minItems: 1, maxItems: 6,
    contains: { properties: { purpose: { const: "reproduces" } }, required: ["purpose"] },
});

function templateError(value, captures) {
    if (value.includes("${") || value.startsWith("$.")) {
        return CAPTURE_SYNTAX_ERROR;
    }
    return captureError(value, captures);
}

function captureError(value, captures) {
    for (const [, name] of value.matchAll(CAPTURE_REFERENCE)) {
        if (!captures.has(name)) {
            return `{{${name}}} was not captured by an earlier step.`;
        }
    }
    return null;
}

function pathError(path, captures) {
    if (/\/\$\./u.test(path.split("?", 1)[0])) {
        return CAPTURE_SYNTAX_ERROR;
    }
    return templateError(path, captures) ?? (LOCAL_PATH.test(path) ? null : "Expected a local HTTP path starting with /.");
}

function bodyError(body, captures) {
    const pending = [body];
    while (pending.length > 0) {
        const value = pending.pop();
        if (typeof value === "string") {
            const error = templateError(value, captures);
            if (error !== null) {
                return error;
            }
        } else if (value !== null && typeof value === "object") {
            for (const item of Object.values(value)) {
                pending.push(item);
            }
        }
    }
    return null;
}

function bodyHasErrors(items, stepPath, label) {
    return items.flatMap((item, index) => TOP_LEVEL_KEY.test(item) ? [] : [{
        path: `${stepPath}.expect.bodyHas[${index}]`,
        message: `${label}: bodyHas lists key names like "error", not values; "${item}" is not a key name. Use bodyMatches only for a value the card states word for word.`,
    }]);
}

function httpErrors(check, index) {
    const errors = [];
    const captures = new Set();
    for (const [stepIndex, { path, body, capture, expect }] of check.steps.entries()) {
        const stepPath = `$[${index}].steps[${stepIndex}]`;
        const label = `${check.id} step ${stepIndex + 1}`;
        for (const [field, error] of [["path", pathError(path, captures)], ["body", bodyError(body, captures)]]) {
            if (error !== null) {
                errors.push({ path: `${stepPath}.${field}`, message: `${label}: ${field}: ${error}` });
            }
        }
        errors.push(...bodyHasErrors(expect.bodyHas ?? [], stepPath, label));
        for (const name of Object.keys(capture ?? {})) {
            captures.add(name);
        }
    }
    return errors;
}

function textErrors(checks, errorOf) {
    return checks.flatMap((check, index) => check.steps.flatMap((step, stepIndex) =>
        Array.from(stringValues(step, `$[${index}].steps[${stepIndex}]`), ({ path, value }) => ({ path, error: errorOf(value) }))
            .filter(({ error }) => error !== null)
            .map(({ path, error }) => ({ path, message: `${check.id} step ${stepIndex + 1}: ${error}` }))));
}

// The runner also accepts already-authored suites for which it has no card.
export function validateRunnableChecks(checks) {
    const result = validateAgainstSchema(checks, acceptanceChecksSchema);
    if (!result.valid) {
        return result;
    }
    const errors = checks.flatMap((check, index) => check.type === "http" ? httpErrors(check, index) : []);
    errors.push(...textErrors(checks, repeatError));
    if (new Set(checks.map(({ id }) => id)).size !== checks.length) {
        errors.push({ path: "$", message: "Acceptance check IDs must be unique." });
    }
    return { valid: errors.length === 0, errors };
}

function* stringValues(value, path) {
    if (typeof value === "string") {
        yield { path, value };
    } else if (value !== null && typeof value === "object") {
        for (const [key, item] of Object.entries(value)) {
            const location = Array.isArray(value) ? `[${key}]` : `.${key}`;
            yield* stringValues(item, `${path}${location}`);
        }
    }
}

function assertedStrings(expect, path) {
    return ["bodyMatches", "bodyEquals"].flatMap((field) => [...stringValues(expect[field], `${path}.expect.${field}`)]);
}

function assertionError(value, captures, sources, sentRepeats) {
    const error = captureError(value, captures);
    if (error !== null) {
        return error;
    }
    const unsent = repeatsIn(value).find((repeat) => !sentRepeats.has(repeat));
    if (unsent !== undefined) {
        return `${unsent} is not sent by this step or an earlier one.`;
    }
    const literal = withoutRepeats(value).replaceAll(CAPTURE_REFERENCE, "").trim();
    if (literal === "" || sources.some((source) => source.includes(literal.toLowerCase()))) {
        return null;
    }
    return `${JSON.stringify(literal)} is not in the card or an earlier step; assert status and key names instead, or only text the card states.`;
}

function groundingErrors(check, index, cardText) {
    const sources = [...cardText];
    const captures = new Set();
    const sentRepeats = new Set();
    const errors = [];
    for (const [stepIndex, step] of check.steps.entries()) {
        const sent = [step.path, ...Array.from(stringValues(step.body, ""), ({ value }) => value)];
        for (const repeat of sent.flatMap(repeatsIn)) {
            sentRepeats.add(repeat);
        }
        for (const { path, value } of assertedStrings(step.expect, `$[${index}].steps[${stepIndex}]`)) {
            const error = assertionError(value, captures, sources, sentRepeats);
            if (error !== null) {
                errors.push({ path, message: `${check.id} step ${stepIndex + 1}: ${error}` });
            }
        }
        const fromStep = [...sent, JSON.stringify(step.body)];
        sources.push(...fromStep.filter((value) => value !== undefined).map((value) => value.toLowerCase()));
        for (const name of Object.keys(step.capture ?? {})) {
            captures.add(name);
        }
    }
    return errors;
}

// A capitalised word inside a control's name or a text, such as Squat in "Edit Squat", is usually an item somebody has to add.
function itemNames(label) {
    const words = label.trim().split(/\s+/u).slice(1);
    return words.flatMap((word) => /\p{Lu}\p{Ll}+/u.exec(word) ?? []);
}

// Advice for a new plan, not a rule: a fixed label can have a capitalised word too.
export function missingItemAdvice(checks) {
    return checks.filter(({ type }) => type === "ui").flatMap((check) => {
        let entered = "";
        for (const [index, { value = "", name = "", text = "" }] of check.steps.entries()) {
            const item = [name, text].flatMap(itemNames).find((word) => !entered.includes(word.toLowerCase()));
            if (item !== undefined) {
                return [`${check.id} step ${index + 1} uses "${item}", but no earlier step of this check enters it. The app starts with no data, so if "${item}" is an item, first add it on screen in this check: fill the form and click its button. If it is a fixed label, keep the step.`];
            }
            entered += `\n${value.toLowerCase()}`;
        }
        return [];
    });
}

export function validateChecks(checks, { title = "", description = "", acceptance_criteria: criteria } = {}) {
    const result = validateRunnableChecks(checks);
    if (!result.valid) {
        return result;
    }
    // The board sends each criterion as { id, text }.
    const cardText = [title, description, ...(criteria ?? []).map(({ text }) => text)].map((value) => value.toLowerCase());
    const errors = checks.flatMap((check, index) => check.type === "http" ? groundingErrors(check, index, cardText) : []);
    errors.push(...textErrors(checks, fillerError));
    return { valid: errors.length === 0, errors };
}
