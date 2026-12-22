import { useCallback, useMemo, useRef, useState } from "react";
import { getModules, getProjects, getStatus, getTasks, moveTask } from "./api.js";
import { applySavedCard, flattenTasks, placeCard, toBoardCards } from "./board-model.js";
import { usePoll } from "./use-poll.js";

const busyMessage = "Another change is still saving. Try again shortly.";

// Everything a project page shows, polled at the intervals the board asks for.
export function useProjectFeed(projectId, isPaused = false) {
    const projects = usePoll(getProjects, { intervalMs: 30000, isPaused });
    const modules = usePoll(() => getModules(projectId), { intervalMs: 30000, deps: [projectId], isPaused });
    const tasks = usePoll(() => getTasks(projectId), { intervalMs: 15000, deps: [projectId], isPaused });
    const status = usePoll(getStatus, { intervalMs: 15000, isPaused });
    const project = projects.data?.find(({ id }) => id === projectId) ?? null;
    const taskList = useMemo(() => flattenTasks(tasks.data), [tasks.data]);
    const reloadAll = () => {
        projects.reload();
        modules.reload();
        tasks.reload();
    };
    return { projects, modules, tasks, status, project, taskList, reloadAll };
}

// Board state: polled cards, plus the card a drop just moved until the next poll.
export function useBoard(projectId) {
    const [dragCount, setDragCount] = useState(0);
    const [saving, setSaving] = useState(false);
    const [local, setLocal] = useState(null);
    const [error, setError] = useState(null);
    const savingRef = useRef(false);
    const feed = useProjectFeed(projectId, dragCount > 0 || saving);
    const base = feed.tasks.data;
    const baseCards = useMemo(() => toBoardCards(base ?? {}), [base]);
    const cards = local && local.base === base ? local.cards : baseCards;

    const beginDrag = useCallback(() => {
        setDragCount((count) => count + 1);
        return () => setDragCount((count) => count - 1);
    }, []);

    const move = useCallback(async (id, to) => {
        const card = cards.find((item) => item.id === id);
        if (!card || card.status === to) return;
        if (savingRef.current) {
            setError(busyMessage);
            return;
        }
        savingRef.current = true;
        setSaving(true);
        const moved = placeCard(cards, { ...card, status: to }, undefined);
        setLocal({ base, cards: moved });
        try {
            const saved = await moveTask(id, to);
            setLocal({ base, cards: applySavedCard(moved, saved) });
        } catch (failure) {
            setLocal(null);
            setError(failure.message);
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    }, [base, cards]);

    return {
        cards,
        feed,
        error,
        beginDrag,
        move,
        dismissError: () => setError(null),
    };
}
