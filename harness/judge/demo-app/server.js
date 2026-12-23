import { readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const PAGES = new URL("./pages/", import.meta.url);

export async function loadPages() {
    const files = (await readdir(PAGES)).filter((name) => name.endsWith(".js"));
    return Promise.all(files.map(async (file) => {
        const { default: page } = await import(new URL(file, PAGES));
        return { slug: file.slice(0, -3), ...page };
    }));
}

export function answer(pages, path) {
    if (path === "/") return { status: 200, body: { pages: pages.map(({ slug, title }) => ({ slug, title })) } };
    const page = pages.find(({ slug }) => path === `/pages/${slug}`);
    return page ? { status: 200, body: page } : { status: 404, body: { error: "Page not found" } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const pages = await loadPages();
    createServer((req, res) => {
        const { status, body } = answer(pages, req.url);
        res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    }).listen(Number(process.env.PORT ?? 3000), "127.0.0.1");
}
