import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";

export async function assertProcessStopped(pid) {
    const deadline = performance.now() + 2_000;
    while (performance.now() < deadline) {
        try {
            process.kill(pid, 0);
        } catch (error) {
            assert.equal(error.code, "ESRCH");
            return;
        }
        await pause(50);
    }
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, `Process ${pid} is still running`);
}
