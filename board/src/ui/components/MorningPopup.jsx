import { useEffect, useId, useRef, useState } from "react";
import { getRunLog } from "../api.js";
import { greeting, isReportDue, markSeen, morningOf, readSeen } from "../morning.js";
import { summaryOf } from "../report-model.js";
import { rangeText } from "../report-time.js";
import { navigate } from "../router.js";
import { realRunStart } from "../run-start.js";
import { useNow } from "../use-now.js";
import { usePoll } from "../use-poll.js";
import { ReportFigures } from "./report/ReportFigures.jsx";
import { ReportHeadline } from "./report/ReportHeadline.jsx";
import "../styles/report.css";

function openModal(dialog) {
    if (!dialog || dialog.open) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
}

function PopupDialog({ summary, now, onOpen, onClose }) {
    const titleId = useId();
    const ref = useRef(null);
    useEffect(() => openModal(ref.current), []);
    return (
        <dialog ref={ref} className="morning-popup crop-marks" aria-labelledby={titleId} onClose={onClose}>
            <p className="report-eyebrow">Morning report, {rangeText(summary.window)}</p>
            <h2 id={titleId} className="morning-greeting">{greeting(now)}</h2>
            <ReportHeadline parts={summary.headline} />
            <ReportFigures summary={summary} />
            <div className="row">
                <button type="button" className="btn-primary" onClick={onOpen}>Open the morning report</button>
                <button type="button" className="btn-secondary" onClick={onClose}>Later</button>
            </div>
        </dialog>
    );
}

// Comes up on the first visit of the day when the run has something new to report.
export function MorningPopup({ route }) {
    const now = useNow();
    const start = realRunStart();
    // Kept next to the stored value, so Later also works where storage is blocked.
    const [closedOn, setClosedOn] = useState(null);
    const seen = readSeen();
    const isDue = route.name !== "report" && closedOn !== morningOf(now) && isReportDue(now, start, seen);
    const log = usePoll(() => getRunLog({ from: start }), { intervalMs: 300000, deps: [start], isPaused: !isDue });
    const summary = log.data ? summaryOf(log.data) : null;

    if (!isDue || !summary || summary.window.end <= (seen.until ?? 0)) return null;

    const close = () => {
        markSeen(now, summary.window.end);
        setClosedOn(morningOf(now));
    };
    const open = () => {
        close();
        navigate("report");
    };
    return <PopupDialog summary={summary} now={now} onOpen={open} onClose={close} />;
}
