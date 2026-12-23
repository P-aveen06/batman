import { spawn } from "node:child_process";

const STOP_MS = 5_000;

// Starts the harness as its own process and kills it on request. SIGKILL can't be caught: the process gets no chance to
// save or clean up, which is what a pulled plug does.
export function createPlug({ file, env, onChange = () => {}, stopMs = STOP_MS }) {
    let child = null;
    let last = { state: "never_started", pid: null, signal: null, at: null };

    function change(next) {
        last = { ...last, ...next, at: new Date().toISOString() };
        onChange(last);
    }

    function plugIn() {
        if (child) return last;
        const started = spawn(process.execPath, [file], { env, detached: true, stdio: ["ignore", "ignore", "inherit"] });
        child = started;
        started.once("error", () => { child = null; change({ state: "stopped", signal: null }); });
        started.once("exit", (_code, signal) => { child = null; change({ state: "stopped", signal }); });
        change({ state: "running", pid: started.pid, signal: null });
        return last;
    }

    async function end(signal) {
        if (!child) return last;
        const ended = child;
        const exited = new Promise((resolve) => { ended.once("exit", resolve); });
        ended.kill(signal);
        const timer = setTimeout(() => ended.kill("SIGKILL"), stopMs);
        await exited;
        clearTimeout(timer);
        return last;
    }

    return { plugIn, pull: () => end("SIGKILL"), stop: () => end("SIGTERM"), status: () => last };
}
