export function FilterButton({ on, onClick, children }) {
    return (
        <button type="button" className={on ? "run-filter is-on" : "run-filter"} aria-pressed={on} onClick={onClick}>
            {children}
        </button>
    );
}
