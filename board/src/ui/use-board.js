import { useCallback, useEffect, useRef, useState } from "react";
import { createTask, getHealth, getTasks, getUsage, moveTask, postComment, updateTask } from "./api.js";
import { applySavedCard, placeCard, toBoardCards } from "./board-model.js";

export function useBoard() {
    const [cards, setCards] = useState([]);
    const [usage, setUsage] = useState(null);
    const [health, setHealth] = useState(null);
    const [isLoading, setLoading] = useState(true);
    const [isSaving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const activity = useRef({ drags: 0, saving: false, version: 0 });

    useEffect(() => {
        const current = activity.current;
        let stopped = false;
        let pending = false;
        async function refresh() {
            if (pending || current.drags || current.saving) return;
            pending = true;
            const version = current.version;
            const isCurrent = () => !stopped && version === current.version;
            try {
                const [tasks, quota, status] = await Promise.all([getTasks(), getUsage(), getHealth().catch(() => undefined)]);
                if (isCurrent()) {
                    setCards(toBoardCards(tasks));
                    setUsage(quota);
                    if (status !== undefined) setHealth(status);
                }
            } catch (failure) {
                if (isCurrent()) setError(failure.message);
            } finally {
                pending = false;
                if (isCurrent()) setLoading(false);
            }
        }
        void refresh();
        const timer = setInterval(refresh, 5000);
        return () => {
            stopped = true;
            clearInterval(timer);
        };
    }, []);

    const beginDrag = useCallback(() => {
        const current = activity.current;
        current.version++;
        current.drags++;
        return () => { current.drags--; };
    }, []);

    async function write(action) {
        const current = activity.current;
        if (current.saving) throw new Error("Another change is still saving. Try again shortly.");
        current.version++;
        current.saving = true;
        setSaving(true);
        try {
            return await action();
        } finally {
            current.saving = false;
            setSaving(false);
        }
    }

    async function saveCard(action) {
        await write(async () => {
            const saved = await action();
            setCards((previous) => applySavedCard(previous, saved));
        });
    }

    async function move(id, to, { index }) {
        const snapshot = cards;
        const card = snapshot.find((item) => item.id === id);
        if (!card) return;
        try {
            await write(async () => {
                setCards(placeCard(snapshot, { ...card, status: to }, index));
                try {
                    const saved = await moveTask(id, to, index + 1);
                    // A successful hold request can leave the card in its original column.
                    setCards(applySavedCard(snapshot, saved));
                } catch (failure) {
                    setCards(snapshot);
                    throw failure;
                }
            });
        } catch (failure) {
            setError(failure.message);
        }
    }

    return {
        cards, usage, health, isLoading, isSaving, error, beginDrag, move,
        dismissError: () => setError(null),
        create: (task) => saveCard(() => createTask(task)),
        update: (id, patch) => saveCard(() => updateTask(id, patch)),
        comment: (id, text) => write(() => postComment(id, text)),
    };
}
