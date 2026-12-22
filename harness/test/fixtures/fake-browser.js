function fakePage(record) {
    return {
        async goto(url, options) { return record("goto", url, options); },
        async reload(options) { return record("reload", options); },
        getByLabel(label, { exact } = {}) {
            return { async fill(value, options) { record("fill", label, value, options, ...(exact ? ["exact"] : [])); } };
        },
        getByRole(role, locator) {
            return { async click(options) { record("click", role, locator, options); } };
        },
        getByText(text) {
            return { filter: (filter) => ({ first: () => ({
                async waitFor(options) { record("waitFor", text, filter, options); },
            }) }) };
        },
    };
}

export function fakeBrowser({ hooks = {} } = {}) {
    const calls = [];
    const record = (name, ...args) => {
        calls.push([name, ...args]);
        return hooks[name]?.(...args);
    };
    const launchBrowser = async (options) => {
        record("launch", options);
        return {
            async newContext() {
                record("newContext");
                return {
                    async newPage() {
                        record("newPage");
                        return fakePage(record);
                    },
                    async close() { record("contextClose"); },
                };
            },
            async close() { record("browserClose"); },
        };
    };
    return { calls, launchBrowser };
}
