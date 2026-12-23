import { useId, useState } from "react";
import { plural } from "../../format.js";
import { chartReading, countUntil, hourTicks } from "../../report-model.js";

const WIDTH = 400;
const HEIGHT = 230;
const PLOT = { left: 26, right: 392, top: 12, bottom: 204 };
const STEPS = 200;

function axisMax(total) {
    const step = [1, 2, 5, 10, 20, 50, 100].find((size) => total / size <= 4) ?? Math.ceil(total / 4);
    return { step, max: Math.max(step, Math.ceil(total / step) * step) };
}

function scales({ window, total }) {
    const { step, max } = axisMax(total);
    const x = (at) => PLOT.left + ((at - window.start) / (window.end - window.start)) * (PLOT.right - PLOT.left);
    const y = (count) => PLOT.bottom - (count / max) * (PLOT.bottom - PLOT.top);
    const lines = [];
    for (let count = 0; count <= max; count += step) lines.push(count);
    return { x, y, lines };
}

// One area per project, each on top of the ones before it. A step up is one merged subtask.
function areaPaths(chart, { x, y }) {
    const times = chart.events.map((event) => event.at);
    const heightAt = (index, at) => chart.series.slice(0, index).reduce((sum, item) => sum + countUntil(item.times, at), 0);
    const edge = (index) => {
        const points = [[x(chart.window.start), y(0)]];
        for (const at of times) {
            points.push([x(at), points.at(-1)[1]], [x(at), y(heightAt(index, at))]);
        }
        points.push([x(chart.window.end), points.at(-1)[1]]);
        return points.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`);
    };
    return chart.series.map((item, index) => ({
        ...item, path: `M${edge(index + 1).join("L")}L${edge(index).reverse().join("L")}Z`,
    }));
}

function StopBands({ stops, x, fill }) {
    return stops.map((stop) => (
        <rect
            key={stop.start}
            fill={fill}
            x={x(stop.start)}
            width={Math.max(2, x(stop.end) - x(stop.start))}
            y={PLOT.top}
            height={PLOT.bottom - PLOT.top}
        />
    ));
}

function ChartTip({ reading, left }) {
    const side = left > 55 ? { right: `${100 - left + 3}%` } : { left: `${left + 3}%` };
    return (
        <div className="chart-tip" style={side}>
            <p className="chart-tip-clock">{reading.clock}{reading.isStopped ? ", unplugged" : ""}</p>
            <p className="chart-tip-total">{reading.total} merged</p>
            <ul>
                {reading.rows.map((row) => (
                    <li key={row.id}><i className={`tone-${row.tone}`} />{row.name}<b>{row.count}</b></li>
                ))}
            </ul>
            {reading.latest && <p className="chart-tip-latest">Latest: {reading.latest}</p>}
        </div>
    );
}

function Legend({ chart }) {
    return (
        <ul className="chart-legend">
            {chart.series.map((item) => <li key={item.id}><i className={`tone-${item.tone}`} />{item.name}</li>)}
            {chart.stops.length > 0 && <li><i className="tone-stop" />Unplugged</li>}
        </ul>
    );
}

// The same numbers as text, for screen readers.
function ChartTable({ chart, ticks }) {
    const moments = [...ticks.map((tick) => tick.at), chart.window.end].map((at) => ({ at, reading: chartReading(chart, at) }));
    return (
        <div className="sr-only">
            <table>
                <caption>Subtasks merged so far</caption>
                <thead>
                    <tr><th scope="col">Time</th>{chart.series.map((item) => <th scope="col" key={item.id}>{item.name}</th>)}</tr>
                </thead>
                <tbody>
                    {moments.map(({ at, reading }) => (
                        <tr key={at}>
                            <th scope="row">{reading.clock}</th>
                            {reading.rows.map((row) => <td key={row.id}>{row.count}</td>)}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

export function MergedChart({ chart }) {
    const titleId = useId();
    const patternId = useId();
    const [step, setStep] = useState(null);
    const { x, y, lines } = scales(chart);
    const ticks = hourTicks(chart.window);
    const at = step === null ? null : chart.window.start + (step / STEPS) * (chart.window.end - chart.window.start);
    const reading = at === null ? null : chartReading(chart, at);
    const point = (event) => {
        const box = event.currentTarget.getBoundingClientRect();
        if (box.width === 0) return;
        const share = (event.clientX - box.left) / box.width;
        setStep(Math.round(Math.min(1, Math.max(0, share)) * STEPS));
    };
    return (
        <figure className="report-chart" aria-labelledby={titleId}>
            <figcaption>
                <span id={titleId}>Merged over the run</span>
                <span className="report-mono">{plural(chart.total, "subtask")}</span>
            </figcaption>
            <Legend chart={chart} />
            <div className="chart-box">
                <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true" focusable="false">
                    <defs>
                        <pattern id={patternId} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                            <rect className="chart-stop" width="2" height="5" />
                        </pattern>
                    </defs>
                    {lines.map((count) => (
                        <g key={count}>
                            <line className="chart-grid" x1={PLOT.left} x2={PLOT.right} y1={y(count)} y2={y(count)} />
                            <text className="chart-label" x={PLOT.left - 6} y={y(count) + 3.5} textAnchor="end">{count}</text>
                        </g>
                    ))}
                    {areaPaths(chart, { x, y }).map((area) => <path key={area.id} className={`chart-area tone-${area.tone}`} d={area.path} />)}
                    <StopBands stops={chart.stops} x={x} fill={`url(#${patternId})`} />
                    {ticks.map((tick) => (
                        <text key={tick.at} className="chart-label" x={x(tick.at)} y={PLOT.bottom + 18} textAnchor="middle">{tick.label}</text>
                    ))}
                    {reading && (
                        <>
                            <line className="chart-cursor" x1={x(at)} x2={x(at)} y1={PLOT.top} y2={PLOT.bottom} />
                            <circle className="chart-dot" cx={x(at)} cy={y(reading.total)} r="4" />
                        </>
                    )}
                </svg>
                <input
                    className="chart-slider"
                    type="range"
                    min="0"
                    max={STEPS}
                    value={step ?? STEPS}
                    aria-label="Time in the chart"
                    aria-valuetext={reading ? `${reading.clock}, ${reading.total} merged` : "End of the run"}
                    style={{ left: `${(PLOT.left / WIDTH) * 100}%`, width: `${((PLOT.right - PLOT.left) / WIDTH) * 100}%` }}
                    onChange={(event) => setStep(Number(event.target.value))}
                    onPointerMove={point}
                    onPointerLeave={() => setStep(null)}
                    onBlur={() => setStep(null)}
                />
                {reading && <ChartTip reading={reading} left={(x(at) / WIDTH) * 100} />}
            </div>
            <ChartTable chart={chart} ticks={ticks} />
        </figure>
    );
}
