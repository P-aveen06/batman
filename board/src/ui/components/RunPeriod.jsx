import { useState } from "react";
import { toInputValue, toIso } from "../run-start.js";
import { FilterButton } from "./FilterButton.jsx";

const RANGES = [
    { id: "real", label: "Real run" },
    { id: "earlier", label: "Earlier tests" },
    { id: "chosen", label: "From a time" },
];

function StartForm({ start, onStart }) {
    const [value, setValue] = useState(toInputValue(start));
    const submit = (event) => {
        event.preventDefault();
        onStart(toIso(value));
    };
    return (
        <form className="run-start" onSubmit={submit}>
            <label className="run-start-label" htmlFor="run-start">Count from</label>
            <input
                id="run-start" className="run-start-input" type="datetime-local" required
                value={value} onChange={(event) => setValue(event.target.value)}
            />
            <button type="submit" className="run-filter">Show</button>
            {start && <button type="button" className="run-filter" onClick={() => onStart(null)}>Clear</button>}
        </form>
    );
}

export function RunPeriod({ range, start, onRange, onStart }) {
    return (
        <div className="run-period">
            <div role="group" aria-label="Period" className="run-filter-group">
                {RANGES.map((r) => (
                    <FilterButton key={r.id} on={range === r.id} onClick={() => onRange(r.id)}>{r.label}</FilterButton>
                ))}
            </div>
            {range === "chosen" && <StartForm start={start} onStart={onStart} />}
        </div>
    );
}
