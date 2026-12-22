import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../../src/ui/api.js";

const KEY = "batman-board-key";

function reply(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: () => (body === undefined ? Promise.reject(new SyntaxError("no body")) : Promise.resolve(body)),
    };
}

describe("api client", () => {
    let fetchMock;

    beforeEach(() => {
        window.localStorage.clear();
        fetchMock = vi.fn(() => Promise.resolve(reply(200, [])));
        vi.stubGlobal("fetch", fetchMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        window.localStorage.clear();
    });

    it("reads parsed JSON from the API without a key", async () => {
        fetchMock.mockResolvedValueOnce(reply(200, [{ id: "a" }]));
        await expect(api.getProjects()).resolves.toEqual([{ id: "a" }]);
        expect(fetchMock).toHaveBeenCalledWith("/api/projects", { method: "GET", headers: {}, body: undefined });
    });

    it("sends the saved key on writes only", async () => {
        window.localStorage.setItem(KEY, "secret");
        await api.updateProject("shelf", { state: "running" });
        const [url, options] = fetchMock.mock.calls[0];
        expect(url).toBe("/api/projects/shelf");
        expect(options.method).toBe("PATCH");
        expect(options.headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer secret" });
        expect(JSON.parse(options.body)).toEqual({ state: "running" });

        await api.getStatus();
        expect(fetchMock.mock.calls[1][1].headers).toEqual({});
    });

    it("throws the API message with its status and opens the key dialog on 401 for writes", async () => {
        fetchMock.mockResolvedValueOnce(reply(401, { error: "A board key is needed to make changes" }));
        const listener = vi.fn();
        window.addEventListener("batman:key-needed", listener);
        const failure = await api.createTask({ title: "x" }).catch((error) => error);
        window.removeEventListener("batman:key-needed", listener);
        expect(failure).toBeInstanceOf(Error);
        expect(failure.message).toBe("A board key is needed to make changes");
        expect(failure.status).toBe(401);
        expect(listener).toHaveBeenCalledOnce();
    });

    it("does not open the key dialog for a 401 on a read", async () => {
        fetchMock.mockResolvedValueOnce(reply(401, { error: "no" }));
        const listener = vi.fn();
        window.addEventListener("batman:key-needed", listener);
        await expect(api.getTasks()).rejects.toThrow("no");
        window.removeEventListener("batman:key-needed", listener);
        expect(listener).not.toHaveBeenCalled();
    });

    it("uses a status message when the error body is missing", async () => {
        fetchMock.mockResolvedValueOnce(reply(500));
        const failure = await api.getHealth().catch((error) => error);
        expect(failure.message).toBe("Request failed (500)");
        expect(failure.status).toBe(500);
    });

    it("returns null for 204", async () => {
        fetchMock.mockResolvedValueOnce(reply(204));
        await expect(api.getHealth()).resolves.toBeNull();
    });

    it("encodes ids and builds the query strings", async () => {
        await api.getTasks("todo-app");
        await api.getTasks();
        await api.getRunLog({ project: "shelf", from: "2026-12-22T00:00:00.000Z" });
        await api.getRunLog();
        await api.getTask("a/b");
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
            "/api/tasks?project=todo-app",
            "/api/tasks",
            "/api/run-log?project=shelf&from=2026-12-22T00%3A00%3A00.000Z",
            "/api/run-log",
            "/api/tasks/a%2Fb",
        ]);
    });

    it("sends the move position only when given", async () => {
        await api.moveTask("t1", "build");
        await api.moveTask("t1", "build", 2);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ to: "build" });
        expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ to: "build", position: 2 });
    });

    it.each([
        ["updateModule", () => api.updateModule("m1", { title: "T" }), "/api/modules/m1", "PATCH"],
        ["createModule", () => api.createModule("p1", { key: "k" }), "/api/projects/p1/modules", "POST"],
        ["addSubtasks", () => api.addSubtasks("m1", [{ title: "t" }]), "/api/modules/m1/tasks", "POST"],
        ["createTask", () => api.createTask({ title: "t" }), "/api/tasks", "POST"],
        ["updateTask", () => api.updateTask("t1", { title: "t" }), "/api/tasks/t1", "PATCH"],
        ["retryTask", () => api.retryTask("t1", "note"), "/api/tasks/t1/retry", "POST"],
        ["postComment", () => api.postComment("t1", "hi"), "/api/tasks/t1/comments", "POST"],
        ["getModules", () => api.getModules("p1"), "/api/projects/p1/modules", "GET"],
        ["getEvents", () => api.getEvents("t1"), "/api/tasks/t1/events", "GET"],
        ["getStatus", () => api.getStatus(), "/api/status", "GET"],
    ])("%s uses %s %s", async (_name, call, url, method) => {
        await call();
        expect(fetchMock.mock.calls[0][0]).toBe(url);
        expect(fetchMock.mock.calls[0][1].method).toBe(method);
    });

    it("keeps the key in localStorage and removes it when empty", () => {
        api.setBoardKey("  abc  ");
        expect(api.getBoardKey()).toBe("abc");
        api.setBoardKey("");
        expect(api.getBoardKey()).toBe("");
    });

    it("treats blocked storage as no key", () => {
        const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new Error("blocked");
        });
        const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("blocked");
        });
        expect(api.getBoardKey()).toBe("");
        expect(() => api.setBoardKey("x")).not.toThrow();
        getItem.mockRestore();
        setItem.mockRestore();
    });
});
