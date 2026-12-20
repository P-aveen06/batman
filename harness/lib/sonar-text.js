import { stripHtmlComments } from "./sanitize.js";

const BREAK_TAGS = new Set(["br", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ol", "p", "pre", "section", "table", "td", "th", "tr", "ul"]);
const ENTITIES = new Map(Object.entries({
    amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: "\"",
    ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", ndash: "–", mdash: "—", hellip: "…",
}));

function decodeEntity(entity, name) {
    if (!name.startsWith("#")) {
        return ENTITIES.get(name.toLowerCase()) ?? entity;
    }
    const hex = name[1]?.toLowerCase() === "x";
    const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (point === 0 || point > 0x10FFFF || (point >= 0xD800 && point <= 0xDFFF)) {
        return entity;
    }
    return String.fromCodePoint(point);
}

export function stripSonarHtml(text) {
    if (typeof text !== "string") {
        return "";
    }
    return stripHtmlComments(text)
        .replaceAll(/<\/?([a-z][\w:-]*)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'<>])*>/giu,
            (_tag, name) => BREAK_TAGS.has(name.toLowerCase()) ? "\n" : "")
        .replaceAll(/&(#x[\da-f]+|#\d+|[a-z]+);/giu, decodeEntity)
        .replaceAll(/\n(?:[\t ]*\n){2,}/gu, "\n\n")
        .trim();
}
