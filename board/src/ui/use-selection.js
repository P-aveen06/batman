import { useCallback, useMemo, useState } from "react";
import { setAutopilot } from "./api.js";
import { changedText } from "./autopilot-model.js";
import { addVisible, liveSelection, toggleId } from "./selection-model.js";

// Which cards are picked on the board. Polling changes the cards but keeps the picks that are still open.
export function useSelection(cards) {
    const [selecting, setSelecting] = useState(false);
    const [picked, setPicked] = useState(() => new Set());
    const selected = useMemo(() => liveSelection(picked, cards), [picked, cards]);

    const toggle = useCallback((id) => setPicked((current) => toggleId(current, id)), []);
    const selectVisible = useCallback((visible) => setPicked((current) => addVisible(current, visible)), []);
    const clear = useCallback(() => setPicked(new Set()), []);
    const toggleSelecting = useCallback(() => {
        setSelecting((value) => !value);
        setPicked(new Set());
    }, []);

    return { selecting, selected, toggle, selectVisible, clear, toggleSelecting };
}

// Turns Autopilot on or off for the picked cards. onSaved runs after a successful save.
export function useBulkAutopilot(projectId, taskIds, onSaved) {
    const [state, setState] = useState({ saving: false, error: null, status: "" });

    const save = async (on) => {
        setState({ saving: true, error: null, status: "" });
        try {
            const result = await setAutopilot(projectId, on, taskIds);
            setState({ saving: false, error: null, status: changedText(on, result.changed) });
            onSaved();
        } catch (failure) {
            setState({ saving: false, error: failure.message, status: "" });
        }
    };

    return { ...state, turnOn: () => save(true), turnOff: () => save(false) };
}
