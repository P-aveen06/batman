import { useEffect, useId, useRef } from "react";
import { insertAt, removeAt, replaceAt } from "../module-draft.js";
import "../styles/new-module.css";

// A list of plain-text criteria. Enter adds a line below and focuses it; Backspace on an empty line removes it.
export function CriteriaList({ label, items, onChange, placeholder = "Something you can see or test", addLabel = "Add a criterion" }) {
    const id = useId();
    const inputs = useRef([]);
    const pending = useRef(null);

    useEffect(() => {
        const index = pending.current;
        if (index === null) return;
        pending.current = null;
        inputs.current[index]?.focus();
    });

    function focusAfterRemoval(index) {
        pending.current = index > 0 ? index - 1 : null;
    }

    function addBelow(index) {
        pending.current = index + 1;
        onChange(insertAt(items, index + 1, [""]));
    }

    function remove(index) {
        focusAfterRemoval(index);
        onChange(removeAt(items, index));
    }

    function handleKey(event, index) {
        if (event.key === "Enter") {
            event.preventDefault();
            addBelow(index);
        } else if (event.key === "Backspace" && !items[index]) {
            event.preventDefault();
            remove(index);
        }
    }

    function addAtEnd() {
        pending.current = items.length;
        onChange([...items, ""]);
    }

    return (
        <div className="criteria-list">
            <span className="criteria-label" id={`${id}-label`}>{label}</span>
            {items.length > 0 && (
                <ul className="criteria-items" aria-labelledby={`${id}-label`}>
                    {items.map((text, index) => (
                        <li key={index} className="criteria-item">
                            <span className="criteria-dot" aria-hidden="true" />
                            <input
                                ref={(element) => { inputs.current[index] = element; }}
                                className="input criteria-input"
                                aria-label={`Criterion ${index + 1}`}
                                value={text}
                                placeholder={placeholder}
                                onChange={(event) => onChange(replaceAt(items, index, event.target.value))}
                                onKeyDown={(event) => handleKey(event, index)}
                            />
                            <button
                                type="button"
                                className="criteria-remove"
                                aria-label={`Remove criterion ${index + 1}`}
                                onClick={() => remove(index)}
                            >
                                <span aria-hidden="true">×</span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            <div>
                <button type="button" className="btn-link" onClick={addAtEnd}>{addLabel}</button>
            </div>
        </div>
    );
}
