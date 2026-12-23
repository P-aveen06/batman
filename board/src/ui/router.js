import { useMemo, useSyncExternalStore } from "react";
import { reportParams } from "./report-period.js";

function decode(value) {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

// The pages in the top bar. Any other address is All projects.
function parseTopPage(name, query) {
    if (name === "run-log") return { name: "runLog", params: query.get("from") ? { from: query.get("from") } : {} };
    if (name === "report") return { name: "report", params: reportParams(query) };
    return { name: "projects", params: {} };
}

function parseHash(hash) {
    const [pathPart, queryPart = ""] = hash.replace(/^#/, "").split("?");
    const parts = pathPart.split("/").filter(Boolean).map(decode);
    const query = new URLSearchParams(queryPart);
    if (parts.length === 0) return { name: "projects", params: {} };
    if (parts[0] === "projects" && parts[1]) {
        if (parts[2] === "board") return { name: "board", params: { project: parts[1] } };
        if (parts.length === 2) return { name: "modules", params: { project: parts[1] } };
    }
    if (parts[0] === "new-module") return { name: "newModule", params: { project: query.get("project") } };
    if (parts[0] === "new-task") return { name: "newTask", params: { project: query.get("project") } };
    if (parts[0] === "tasks" && parts[1]) return { name: "task", params: { task: parts[1] } };
    return parseTopPage(parts[0], query);
}

function withQuery(path, values) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
        if (value) query.set(key, value);
    }
    const text = query.toString();
    return text ? `${path}?${text}` : path;
}

export function href(name, params = {}) {
    const project = encodeURIComponent(params.project ?? "");
    const task = encodeURIComponent(params.task ?? "");
    switch (name) {
        case "modules": return `#/projects/${project}`;
        case "board": return `#/projects/${project}/board`;
        case "newModule": return `#${withQuery("/new-module", { project: params.project })}`;
        case "newTask": return `#${withQuery("/new-task", { project: params.project })}`;
        case "task": return `#/tasks/${task}`;
        case "runLog": return `#${withQuery("/run-log", { from: params.from })}`;
        case "report": return `#${withQuery("/report", { of: params.of, days: params.days, day: params.day })}`;
        default: return "#/";
    }
}

export function navigate(name, params) {
    window.location.hash = href(name, params).slice(1);
}

function subscribe(onChange) {
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
}

const readHash = () => window.location.hash;

export function useRoute() {
    const hash = useSyncExternalStore(subscribe, readHash, () => "");
    return useMemo(() => parseHash(hash), [hash]);
}
