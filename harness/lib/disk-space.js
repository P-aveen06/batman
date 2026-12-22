import { statfs } from "node:fs/promises";

export const MIN_FREE_BYTES = 2 * 1024 ** 3;

// Bytes this user may still write on the disk that holds dir.
export async function freeBytes(dir) {
    const { bavail, bsize } = await statfs(dir);
    return bavail * bsize;
}

// Tracks whether the disk holds less than minFree. Each change is logged once and passed to onChange.
export function createDiskGuard({ dir, log, measure = freeBytes, minFree = MIN_FREE_BYTES, onChange = () => {} }) {
    let low = false;
    let statFailed = false;
    return {
        // Samples the disk and returns whether it is short now. A failed sample never blocks a claim.
        async isLow() {
            let free;
            try {
                free = await measure(dir);
            } catch {
                if (!statFailed) log.warn("recovery", { details: { reason: "disk_check_failed" } });
                statFailed = true;
                return false;
            }
            const short = free < minFree;
            if (short !== low) {
                low = short;
                if (short) log.error("disk_low", { details: { free_bytes: free } });
                else log.info("disk_ok", { details: { free_bytes: free } });
                onChange(short);
            }
            return low;
        },
    };
}
