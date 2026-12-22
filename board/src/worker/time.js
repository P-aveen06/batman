export const MINUTE_MS = 60_000;
export const shiftIso = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();
export const minutesBefore = (iso, minutes) => shiftIso(iso, -minutes * MINUTE_MS);
export const canonicalIso = (value) => new Date(Date.parse(value)).toISOString();
export const isIso = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));
