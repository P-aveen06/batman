export function isFailedCheck({ result, passed }) {
    return result !== "pass" && passed !== true && result !== "uncertain";
}
