const facts = [
    "Starts on its own when its turn comes, if the project is switched on. You don't move the card.",
    "Goes through every stage: Build, Code Validation, In PR.",
    "Fixes its own mistakes if tests or the Sonar gate fail, up to 3 tries.",
    "Continues after a crash or restart. Finished steps are kept.",
    "Merges into the integration branch, never into main. Main is always yours to merge.",
    "Stops and asks you when it has a question, runs out of tries, or hits a merge conflict.",
    "You can turn it on or off for one subtask, for the cards you select, or for a whole project.",
];

export function AutopilotCard() {
    return (
        <section className="card autopilot-card" aria-labelledby="autopilot-card-heading">
            <h2 id="autopilot-card-heading" className="autopilot-card-title">Autopilot</h2>
            <ul className="autopilot-card-list">
                {facts.map((fact) => <li key={fact}>{fact}</li>)}
            </ul>
        </section>
    );
}
