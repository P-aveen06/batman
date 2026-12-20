import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        projects: [
            {
                plugins: [cloudflareTest(async () => ({
                    wrangler: { configPath: "./wrangler.jsonc" },
                    miniflare: { bindings: { TEST_MIGRATIONS: await readD1Migrations("./migrations") } },
                }))],
                test: { name: "workers", include: ["test/*.test.js"] },
            },
            {
                plugins: [react()],
                test: { name: "ui", environment: "jsdom", include: ["test/ui/**/*.test.jsx"] },
            },
        ],
        coverage: {
            provider: "istanbul",
            include: ["src/worker/**/*.js", "src/ui/**/*.{js,jsx}"],
            reporter: ["text", "lcov"],
            thresholds: { lines: 80, statements: 80 },
        },
    },
});
