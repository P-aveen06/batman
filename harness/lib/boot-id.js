import { readFileSync } from "node:fs";

// The kernel's UUID for this boot. A pid from an earlier boot names nothing now, so state records it next to the pid.
export function readBootId(file = "/proc/sys/kernel/random/boot_id") {
    try {
        return readFileSync(file, "utf8").trim() || null;
    } catch {
        // macOS and other systems have no boot id: callers then fall back to the pid alone.
        return null;
    }
}
