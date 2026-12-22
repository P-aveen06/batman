import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

// A dying process closes its pipes before the kernel marks it as a zombie, so a check right after the command returns
// can run too early. A zombie has exited, so it counts as stopped.
function isStopped(pid) {
    try {
        process.kill(pid, 0);
    } catch (error) {
        if (error.code === "ESRCH") return true;
        throw error;
    }
    if (process.platform !== "linux") return false;
    try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        return stat[stat.lastIndexOf(")") + 2] === "Z";
    } catch (error) {
        if (error.code === "ENOENT" || error.code === "ESRCH") return true;
        throw error;
    }
}

export async function assertProcessStopped(pid) {
    const deadline = performance.now() + 2_000;
    while (!isStopped(pid)) {
        if (performance.now() >= deadline) assert.fail(`Process ${pid} is still running`);
        await pause(10);
    }
}
