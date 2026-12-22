export function FilterButton({ on, onClick, standing, children }) {
    const classes = ["run-filter", on && "is-on", standing && `is-${standing}-project`].filter(Boolean).join(" ");
    return (
        <button type="button" className={classes} aria-pressed={on} onClick={onClick}>
            {children}
        </button>
    );
}
