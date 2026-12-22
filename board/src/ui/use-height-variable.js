import { useEffect } from "react";

// Writes the element's height in px to a CSS variable on <html>, and keeps it current.
// Does nothing where ResizeObserver is missing (jsdom).
export function useHeightVariable(ref, name) {
    useEffect(() => {
        const element = ref.current;
        if (!element || typeof ResizeObserver === "undefined") return undefined;
        const root = document.documentElement;
        const observer = new ResizeObserver(() => {
            root.style.setProperty(name, `${element.getBoundingClientRect().height}px`);
        });
        observer.observe(element);
        return () => {
            observer.disconnect();
            root.style.removeProperty(name);
        };
    }, [ref, name]);
}
