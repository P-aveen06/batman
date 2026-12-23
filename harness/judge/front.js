import { preview } from "vite";

// The one address that a judge opens. Vite serves the board's page from its folder and passes three kinds of requests on,
// each to a fixed address on this computer: the board's data, the plug, and the simulated pull requests.
const { SITE_DIR, FRONT_PORT, BOARD_URL, JUDGE_URL, GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: domain } = process.env;

await preview({
    configFile: false, root: SITE_DIR, build: { outDir: SITE_DIR }, logLevel: "error",
    preview: {
        host: "127.0.0.1", port: Number(FRONT_PORT), strictPort: true, open: false, cors: false,
        allowedHosts: domain ? [`.${domain}`] : [],
        proxy: {
            "/api/": BOARD_URL,
            "/judge/status": JUDGE_URL, "/judge/plug": JUDGE_URL, "/judge/projects": JUDGE_URL, "/simulated_run/": JUDGE_URL,
        },
    },
});
