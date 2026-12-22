function joinAfter(index, count) {
    if (index === count - 1) return ".";
    return index === count - 2 ? ", and " : ", ";
}

// "12 subtasks merged, 2 need you, and it stopped 1 time." with the part that needs you in orange.
export function ReportHeadline({ parts }) {
    return (
        <p className="report-headline">
            {parts.map((part, index) => (
                <span key={part.text}>
                    <span className={part.hot ? "is-hot" : undefined}>{part.text}</span>
                    {joinAfter(index, parts.length)}
                </span>
            ))}
        </p>
    );
}
