import { StringDecoder } from "node:string_decoder";

// A line longer than this is dropped up to its newline, so the reader never holds more than this much of one line.
const MAX_LINE_BYTES = 8 * 1024 * 1024;

// Reads Tirion's JSONL stdout as its chunks arrive. A line that is a JSON object goes to onEvent; any other line with text
// counts as unparsed. Only the line being read is held in memory.
export function createEventReader({ onEvent }) {
    const decoder = new StringDecoder("utf8");
    let pieces = [];
    let pieceBytes = 0;
    let dropping = false;
    let unparsed = 0;

    function addText(text) {
        if (dropping || text === "") return;
        pieceBytes += Buffer.byteLength(text);
        if (pieceBytes > MAX_LINE_BYTES) {
            dropping = true;
            pieces = [];
            unparsed += 1;
        } else {
            pieces.push(text);
        }
    }

    function endLine() {
        const text = pieces.join("");
        const dropped = dropping;
        pieces = [];
        pieceBytes = 0;
        dropping = false;
        if (!dropped) readLine(text);
    }

    function readLine(text) {
        if (!text.trim()) return;
        const event = parseObject(text);
        if (event) onEvent(event);
        else unparsed += 1;
    }

    // Each newline ends the line being read. The text after the last newline is the start of the next line.
    function feed(text) {
        const lines = text.split("\n");
        const rest = lines.pop();
        for (const line of lines) {
            addText(line);
            endLine();
        }
        addText(rest);
    }

    return {
        push(chunk) {
            feed(decoder.write(chunk));
        },
        // A last line without a newline is read too.
        end() {
            feed(decoder.end());
            endLine();
            return { unparsed };
        },
    };
}

function parseObject(text) {
    try {
        const value = JSON.parse(text);
        return value && typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch {
        return null;
    }
}
