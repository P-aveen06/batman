import { windowText } from "../../report-model.js";
import { MergedChart } from "./MergedChart.jsx";
import { ReportFigures } from "./ReportFigures.jsx";
import { ReportHeadline } from "./ReportHeadline.jsx";

export function ReportHero({ summary, chart, now }) {
    return (
        <section className="report-hero" aria-label="Summary">
            <div className="report-hero-text">
                <p className="report-tag">Morning report, {windowText(summary.window, now)}</p>
                <ReportHeadline parts={summary.headline} />
                <p className="report-lines">{summary.lines.join(" ")}</p>
                <ReportFigures summary={summary} />
            </div>
            <MergedChart chart={chart} />
        </section>
    );
}
