export class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

export const json = (data, status = 200) => Response.json(data, { status });
export const notFound = (message = "Task not found") => new HttpError(404, message);
export const conflict = (reason) => new HttpError(409, reason);
export const MAX_WRITE_ATTEMPTS = 4;
export const writeConflict = () => conflict("Task changed during the request; try again");

export const text = (value) => typeof value === "string";
export const nonBlank = (value) => text(value) && value.trim().length > 0;
export const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
export const optional = (validate) => (value) => value === undefined || validate(value);
export const oneLine = (value) => value.trim().replace(/\s+/g, " ");

export const isUniqueError = (error) => /UNIQUE constraint failed/.test(String(error?.message ?? error));

export async function readInput(request, fields) {
    let data;
    try {
        data = await request.json();
    } catch {
        throw new HttpError(400, "Expected a JSON object");
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new HttpError(400, "Expected a JSON object");
    const result = {};
    for (const [name, validate] of Object.entries(fields)) {
        if (!validate(data[name])) throw new HttpError(400, `Invalid ${name}`);
        if (data[name] !== undefined) result[name] = data[name];
    }
    return result;
}
