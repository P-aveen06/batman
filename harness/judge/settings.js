import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// The owner of every demo repo. GitHub account names cannot hold an underscore, so this can never be a real account.
export const OWNER = "simulated_run";
export const ROOT = fileURLToPath(new URL("../../", import.meta.url));

export const repoOf = (id) => `${OWNER}/${id}`;

// An id can come from an address, so anything that could point outside the repos folder is refused.
export function bareRepo(dir, id) {
    if (!/^[a-z0-9-]+$/u.test(id)) throw new RangeError("Unknown demo project");
    return join(dir, "repos", `${id}.git`);
}

// The address a browser uses. In GitHub Codespaces every port has its own address.
export function publicUrl(port, env = process.env) {
    const { CODESPACE_NAME: name, GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: domain } = env;
    return name && domain ? `https://${name}-${port}.${domain}` : `http://localhost:${port}`;
}

// The stand-ins answer at once. These pauses leave time to watch a ticket and to pull the plug in the middle of a step.
export function pause(seconds, env = process.env) {
    const pace = Number(env.JUDGE_PACE ?? 1);
    return sleep(seconds * 1_000 * (Number.isFinite(pace) && pace >= 0 ? pace : 1));
}
