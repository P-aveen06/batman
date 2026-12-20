export function BoardAlert({ message, dismiss }) {
    if (!message) return null;
    return (
        <div className="board-alert">
            <span role="alert">{message}</span>
            <button type="button" onClick={dismiss}>Dismiss</button>
        </div>
    );
}
