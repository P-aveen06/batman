import { validateAgainstSchema } from "@future-agi/omega-core";

export const text = { type: "string", minLength: 1 };
const LOCAL_PATH = /^\/(?!\/)[^\\\s#]*$/u;
const TOP_LEVEL_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/u;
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
    bodyHas: arraySchema({ type: "string" }, { description: "top-level key names only, e.g. \"error\"; use bodyMatches to assert a value" }),
    bodyEquals: dataObject("^", {}),
    bodyMatches: {},
    bodyArrayUniqueBy: text,
}, ["status"]);

const capturePath = { ...text, pattern: "^(?:\\$|\\$?\\.[\\w-]+|[\\w-]+)(?:(?:\\.[\\w-]+)|(?:\\[\\d+\\]))*$" };
const step = objectSchema({
    method: { enum: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] },
    // Check the path format alongside templates so both errors can name the check and step.
    path: { ...text, description: "A local HTTP path starting with /." },
    body: {},
    expect,
    capture: dataObject("^[A-Za-z_][A-Za-z0-9_]*$", capturePath),
}, ["method", "path", "expect"]);

export const acceptanceChecksSchema = arraySchema(objectSchema({
    id: { type: "string", pattern: "^AC[1-9]\\d*$" },
    title: text,
    type: { const: "http" },
    purpose: { enum: ["reproduces", "regression"] },
    steps: arraySchema(step, { minItems: 1 }),
}), {
    minItems: 1, maxItems: 6,
    contains: { properties: { purpose: { const: "reproduces" } }, required: ["purpose"] },
});

function templateError(value, captures) {
    if (value.includes("${") || value.startsWith("$.")) {
        return CAPTURE_SYNTAX_ERROR;
    }
    for (const [, name] of value.matchAll(/\{\{([A-Za-z_]\w*)\}\}/gu)) {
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

function checkErrors(check, index) {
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

export function validateChecks(checks) {
    const result = validateAgainstSchema(checks, acceptanceChecksSchema);
    if (!result.valid) {
        return result;
    }
    const errors = checks.flatMap(checkErrors);
    if (new Set(checks.map(({ id }) => id)).size !== checks.length) {
        errors.push({ path: "$", message: "Acceptance check IDs must be unique." });
    }
    return { valid: errors.length === 0, errors };
}
