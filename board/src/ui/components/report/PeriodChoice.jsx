import { dayKey, DAY_CHOICES, moveDay } from "../../report-period.js";
import { navigate } from "../../router.js";
import { FilterButton } from "../FilterButton.jsx";

const go = (params) => navigate("report", params);

export function PeriodChoice({ period, now }) {
    const today = dayKey(now);
    const day = period.day ?? "";
    const choose = (event) => go({ day: event.target.value });
    return (
        <div role="group" aria-label="Period" className="row report-period">
            <FilterButton on={period.id === "real"} onClick={() => go()}>Real run</FilterButton>
            <FilterButton on={period.id === "tests"} onClick={() => go({ of: "tests" })}>Earlier tests</FilterButton>
            {DAY_CHOICES.map((days) => (
                <FilterButton key={days} on={period.id === `days-${days}`} onClick={() => go({ days })}>Last {days} days</FilterButton>
            ))}
            <span className="report-day">
                <button type="button" className="run-filter" aria-label="Previous day" onClick={() => go({ day: moveDay(day || today, -1) })}>
                    <span aria-hidden="true">‹</span>
                </button>
                <input
                    type="date" aria-label="One day" className={day ? "run-filter is-on" : "run-filter"}
                    value={day} max={today} onChange={choose}
                />
                <button
                    type="button" className="run-filter" aria-label="Next day" disabled={!day || day >= today}
                    onClick={() => go({ day: moveDay(day, 1) })}
                >
                    <span aria-hidden="true">›</span>
                </button>
            </span>
        </div>
    );
}
