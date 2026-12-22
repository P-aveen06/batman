import "@testing-library/jest-dom/vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtures, stubApi } from "./fetch-mock.js";

describe("main entry", () => {
    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
        document.body.innerHTML = "";
        window.location.hash = "";
    });

    it("mounts the shell into #root", async () => {
        const root = document.createElement("div");
        root.id = "root";
        document.body.append(root);
        stubApi({
            "GET /projects": fixtures.projects,
            "GET /tasks": fixtures.tasks,
            "GET /projects/shelf/modules": fixtures.modules.shelf,
            "GET /projects/desk/modules": fixtures.modules.desk,
            "GET /status": { __status: 500, body: { error: "Not yet" } },
            "GET /health": null,
            "GET /run-log": { __status: 500, body: { error: "Not yet" } },
        });
        await import("../../src/ui/main.jsx");
        await waitFor(() => expect(screen.getByRole("heading", { name: "All projects", level: 1 })).toBeInTheDocument());
        expect(root.querySelector("header")).not.toBeNull();
    });
});
