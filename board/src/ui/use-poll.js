import { useCallback, useEffect, useRef, useState } from "react";

// Loads now, then every intervalMs while the tab is visible. Requests never overlap,
// and an answer for an older set of deps is dropped.
export function usePoll(load, { intervalMs = 15000, deps = [], isPaused = false } = {}) {
    const depKey = JSON.stringify(deps);
    const [state, setState] = useState({ key: null, data: null, error: null, loaded: false });
    const loadRef = useRef(load);
    const reloadRef = useRef(() => {});

    useEffect(() => {
        loadRef.current = load;
    });

    useEffect(() => {
        let stopped = false;
        let inFlight = false;
        let again = false;

        const run = async () => {
            if (stopped) return;
            if (inFlight) {
                again = true;
                return;
            }
            inFlight = true;
            try {
                const data = await loadRef.current();
                if (!stopped) setState({ key: depKey, data, error: null, loaded: true });
            } catch (failure) {
                if (!stopped) {
                    setState((previous) => ({
                        key: depKey,
                        data: previous.key === depKey ? previous.data : null,
                        error: failure.message,
                        loaded: true,
                    }));
                }
            } finally {
                inFlight = false;
                if (again && !stopped) {
                    again = false;
                    void run();
                }
            }
        };

        const tick = () => {
            if (document.visibilityState !== "hidden") void run();
        };
        const onVisible = () => {
            if (!isPaused && document.visibilityState === "visible") void run();
        };

        reloadRef.current = () => { void run(); };
        document.addEventListener("visibilitychange", onVisible);
        let timer = null;
        if (!isPaused) {
            void run();
            timer = setInterval(tick, intervalMs);
        }
        return () => {
            stopped = true;
            reloadRef.current = () => {};
            document.removeEventListener("visibilitychange", onVisible);
            if (timer) clearInterval(timer);
        };
    }, [depKey, intervalMs, isPaused]);

    const reload = useCallback(() => reloadRef.current(), []);
    const current = state.key === depKey;
    return {
        data: current ? state.data : null,
        error: current ? state.error : null,
        isLoading: !(current && state.loaded),
        reload,
    };
}
