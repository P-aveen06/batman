import { useState } from "react";
import { Chip } from "./Chip.jsx";
import { subtaskRows } from "../run-log-model.js";

const SHOWN = 5;
const SORTS = [
    { id: "new", label: "Newest first" },
    { id: "longest", label: "Longest first" },
];

function SubtaskRow({ row }) {
    return (
        <tr>
            <th scope="row">
                <span className="run-session-title">{row.title}</span>
                {row.module && <span className="muted small">{row.module}</span>}
            </th>
            <td>{row.project}</td>
            <td className="num">{row.started}</td>
            <td className="num">{row.ended}</td>
            <td className="num">{row.played}</td>
            <td className="num">{row.unplugged}</td>
            <td className="num">{row.tries}</td>
            <td className="num"><Chip kind={row.result[1]}>{row.result[0]}</Chip></td>
        </tr>
    );
}

export function SubtaskTable({ tasks, names }) {
    const [sort, setSort] = useState("new");
    const [all, setAll] = useState(false);
    const rows = subtaskRows(tasks, names, sort);
    const shown = all ? rows : rows.slice(0, SHOWN);
    return (
        <section aria-labelledby="run-subtasks-title" className="card run-subtasks">
            <div className="run-section-head">
                <h2 id="run-subtasks-title" className="run-section-title">Subtasks</h2>
                <div role="group" aria-label="Sort subtasks" className="run-filter-group">
                    {SORTS.map((s) => (
                        <button key={s.id} type="button" className={sort === s.id ? "run-filter is-on" : "run-filter"} aria-pressed={sort === s.id} onClick={() => setSort(s.id)}>
                            {s.label}
                        </button>
                    ))}
                </div>
            </div>
            <div className="table">
                <table>
                    <thead>
                        <tr>
                            <th scope="col">Subtask</th>
                            <th scope="col">Project</th>
                            <th scope="col" className="num">Started</th>
                            <th scope="col" className="num">Ended</th>
                            <th scope="col" className="num">Played</th>
                            <th scope="col" className="num">Unplugged</th>
                            <th scope="col" className="num">Tries</th>
                            <th scope="col" className="num">Result</th>
                        </tr>
                    </thead>
                    <tbody>
                        {shown.map((row) => <SubtaskRow key={row.key} row={row} />)}
                    </tbody>
                </table>
            </div>
            {rows.length > SHOWN && (
                <button type="button" className="btn-secondary run-show-all" aria-expanded={all} onClick={() => setAll(!all)}>
                    {all ? "Show fewer subtasks" : `Show all ${rows.length} subtasks`}
                </button>
            )}
        </section>
    );
}
