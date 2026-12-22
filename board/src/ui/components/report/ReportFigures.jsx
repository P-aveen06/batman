function Figure({ value, label, isHot }) {
    return (
        <div>
            <dd className={isHot ? "is-hot" : undefined}>{value}</dd>
            <dt>{label}</dt>
        </div>
    );
}

export function ReportFigures({ summary }) {
    return (
        <dl className="report-figures">
            <Figure value={summary.merged} label={summary.merged === 1 ? "subtask merged" : "subtasks merged"} />
            <Figure value={summary.needsYou} label={summary.needsYou === 1 ? "needs you" : "need you"} isHot={summary.needsYou > 0} />
            <Figure value={summary.played} label="played" />
        </dl>
    );
}
