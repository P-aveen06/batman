import { useEffect, useId, useState } from "react";
import { getEvents } from "../api.js";

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function TimelineEvents({ events }) {
    if (!events) return <p>Loading timeline…</p>;
    if (!events.length) return <p>No events yet.</p>;
    return (
        <ol className="timeline">
            {events.map((event) => (
                <li key={event.id}>
                    <div className="event-meta">
                        <time dateTime={event.at}>{dateTime.format(new Date(event.at))}</time>
                        <span>{event.actor}</span>
                    </div>
                    <p>{event.summary}</p>
                    {event.details != null && <details>
                        <summary tabIndex={0}>Event details</summary>
                        <pre>{JSON.stringify(event.details, null, 4)}</pre>
                    </details>}
                </li>
            ))}
        </ol>
    );
}

export function CardTimeline({ cardId, postComment, isSaving }) {
    const id = useId();
    const [events, setEvents] = useState(null);
    const [loadError, setLoadError] = useState(null);
    const [commentError, setCommentError] = useState(null);
    const [reload, setReload] = useState(0);
    const [comment, setComment] = useState("");

    useEffect(() => {
        let active = true;
        getEvents(cardId).then((rows) => {
            if (!active) return;
            setEvents(rows.toSorted((a, b) => b.at.localeCompare(a.at)));
            setLoadError(null);
        }).catch((failure) => {
            if (active) setLoadError(failure.message);
        });
        return () => { active = false; };
    }, [cardId, reload]);

    async function submit(event) {
        event.preventDefault();
        const text = comment.trim();
        if (!text) return;
        setCommentError(null);
        try {
            await postComment(cardId, text);
            setComment("");
            setReload((count) => count + 1);
        } catch (failure) {
            setCommentError(failure.message);
        }
    }

    return (
        <section className="card-history" aria-labelledby={`${id}-heading`}>
            <h2 id={`${id}-heading`}>Timeline</h2>
            {loadError ? <p role="alert" className="error-message">{loadError}</p> : <TimelineEvents events={events} />}
            <form className="comment-form" onSubmit={submit}>
                <div className="field">
                    <label htmlFor={`${id}-comment`}>Comment</label>
                    <textarea id={`${id}-comment`} rows={2} value={comment} disabled={isSaving}
                        onChange={(event) => setComment(event.target.value)} required />
                </div>
                <button type="submit" disabled={isSaving}>Post comment</button>
                {commentError && <p role="alert" className="error-message">{commentError}</p>}
            </form>
        </section>
    );
}
