function positiveInteger(value) {
    if (typeof value !== "string" || !/^\d+$/.test(value)) return undefined;
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

export function readConfig(env) {
    const runLimit = positiveInteger(env.RUN_LIMIT_PER_DAY);
    if (runLimit === undefined) throw new Error("RUN_LIMIT_PER_DAY is not set");
    return {
        runLimit,
        runDayTimeZone: env.RUN_DAY_TZ ?? "Asia/Kolkata",
        leaseMinutes: positiveInteger(env.LEASE_MINUTES) ?? 5,
        harnessToken: env.HARNESS_TOKEN,
        boardApiKey: env.BOARD_API_KEY,
        serialPipeline: env.SERIAL_PIPELINE !== "false",
    };
}
