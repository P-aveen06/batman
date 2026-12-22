import { runLogFileName, runLogJson, runLogText, saveFile } from "../run-log-file.js";

// Saves what the page shows. `data` is null while there is nothing to save.
export function RunLogDownload({ data, about }) {
    const saveText = () => saveFile(runLogFileName(data.now, "md"), runLogText(data, about), "text/markdown");
    const saveJson = () => saveFile(runLogFileName(data.now, "json"), runLogJson(data, about), "application/json");
    return (
        <div className="run-download">
            <button type="button" className="btn-primary" disabled={!data} onClick={saveText}>Download run log</button>
            <button type="button" className="btn-secondary" disabled={!data} onClick={saveJson}>As JSON</button>
        </div>
    );
}
