export function ProgressBar({ segments = [] }) {
    return (
        <div className="progress" aria-hidden="true">
            {segments.map((kind, index) => (
                <span key={index} className={`progress-seg progress-${kind}`} />
            ))}
        </div>
    );
}
