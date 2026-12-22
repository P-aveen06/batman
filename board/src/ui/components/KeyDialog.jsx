import { useEffect, useId, useState } from "react";
import { getBoardKey, setBoardKey } from "../api.js";

export function KeyDialog({ open, onClose }) {
    if (!open) return null;
    return <KeyForm onClose={onClose} />;
}

// Mounted only while open, so every opening starts with an empty field.
function KeyForm({ onClose }) {
    const titleId = useId();
    const inputId = useId();
    const [value, setValue] = useState("");
    const [hasKey] = useState(() => getBoardKey() !== "");

    useEffect(() => {
        const onKeyDown = (event) => {
            if (event.key === "Escape") onClose();
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [onClose]);

    const save = (event) => {
        event.preventDefault();
        if (value.trim() === "") return;
        setBoardKey(value);
        onClose();
    };
    const remove = () => {
        setBoardKey("");
        onClose();
    };

    return (
        <div className="modal-backdrop" role="presentation" onClick={(event) => {
            if (event.target === event.currentTarget) onClose();
        }}>
            <div className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
                <h2 id={titleId} className="modal-title">Board key</h2>
                <p className="muted">Changes need the board key. It stays in this browser.</p>
                <form className="stack" onSubmit={save}>
                    <div className="field">
                        <label htmlFor={inputId}>Board key</label>
                        <input
                            id={inputId}
                            className="input"
                            type="password"
                            autoComplete="off"
                            autoFocus
                            value={value}
                            onChange={(event) => setValue(event.target.value)}
                        />
                    </div>
                    <p className="small muted">{hasKey ? "A key is saved in this browser." : "No key is saved in this browser."}</p>
                    <div className="row modal-actions">
                        <button type="submit" className="btn-primary" disabled={value.trim() === ""}>Save</button>
                        <button type="button" className="btn-secondary" onClick={remove} disabled={!hasKey}>Remove</button>
                        <button type="button" className="btn-link" onClick={onClose}>Cancel</button>
                    </div>
                </form>
            </div>
        </div>
    );
}
