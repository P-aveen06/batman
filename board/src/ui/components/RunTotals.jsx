export function RunTotals({ tiles }) {
    return (
        <section aria-label="Totals" className="card run-totals">
            {tiles.map((tile, index) => (
                <div key={tile.id} className={index === 0 ? "run-tile run-tile-main" : "run-tile"}>
                    <span className="run-tile-label">{tile.label}</span>
                    <span className="run-tile-value">{tile.value}</span>
                    {tile.sub && <span className="run-tile-sub">{tile.sub}</span>}
                </div>
            ))}
        </section>
    );
}
