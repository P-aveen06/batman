import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { href, navigate, useRoute } from "../../src/ui/router.js";

const T = "2026-12-22T22:00:00.000Z";

describe("router", () => {
    beforeEach(() => {
        window.location.hash = "";
    });

    afterEach(() => {
        window.location.hash = "";
    });

    it.each([
        ["", { name: "projects", params: {} }],
        ["#/", { name: "projects", params: {} }],
        ["#/projects/shelf", { name: "modules", params: { project: "shelf" } }],
        ["#/projects/shelf/board", { name: "board", params: { project: "shelf" } }],
        ["#/new-module?project=shelf", { name: "newModule", params: { project: "shelf" } }],
        ["#/new-module", { name: "newModule", params: { project: null } }],
        ["#/new-task?project=shelf", { name: "newTask", params: { project: "shelf" } }],
        ["#/tasks/t%2F1", { name: "task", params: { task: "t/1" } }],
        ["#/tasks/%E0%A4%A", { name: "task", params: { task: "%E0%A4%A" } }],
        ["#/run-log", { name: "runLog", params: {} }],
        ["#/run-log?from=2026-12-22T22:00:00Z", { name: "runLog", params: { from: "2026-12-22T22:00:00Z" } }],
        ["#/report", { name: "report", params: {} }],
        ["#/report?of=tests", { name: "report", params: { of: "tests" } }],
        ["#/report?of=other", { name: "report", params: {} }],
        ["#/unknown/place", { name: "projects", params: {} }],
        ["#/projects", { name: "projects", params: {} }],
    ])("reads %s", (hash, expected) => {
        window.location.hash = hash;
        const { result } = renderHook(() => useRoute());
        expect(result.current).toEqual(expected);
    });

    it("writes hrefs for each route", () => {
        expect(href("projects")).toBe("#/");
        expect(href("modules", { project: "shelf" })).toBe("#/projects/shelf");
        expect(href("board", { project: "shelf" })).toBe("#/projects/shelf/board");
        expect(href("newModule", { project: "shelf" })).toBe("#/new-module?project=shelf");
        expect(href("newModule")).toBe("#/new-module");
        expect(href("newTask", { project: "a b" })).toBe("#/new-task?project=a+b");
        expect(href("task", { task: "t/1" })).toBe("#/tasks/t%2F1");
        expect(href("runLog")).toBe("#/run-log");
        expect(href("runLog", { from: T })).toBe("#/run-log?from=2026-12-22T22%3A00%3A00.000Z");
        expect(href("nothing")).toBe("#/");
    });

    it("navigates and updates the route when the hash changes", async () => {
        const { result } = renderHook(() => useRoute());
        act(() => navigate("board", { project: "shelf" }));
        expect(window.location.hash).toBe("#/projects/shelf/board");
        await waitFor(() => expect(result.current).toEqual({ name: "board", params: { project: "shelf" } }));
    });
});
