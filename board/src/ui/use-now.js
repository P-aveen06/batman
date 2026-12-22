import { useEffect, useState } from "react";

// The current time, renewed every minute and whenever the tab comes back into view.
export function useNow(intervalMs = 60000) {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const renew = () => {
            if (document.visibilityState !== "hidden") setNow(new Date());
        };
        const timer = setInterval(renew, intervalMs);
        document.addEventListener("visibilitychange", renew);
        return () => {
            clearInterval(timer);
            document.removeEventListener("visibilitychange", renew);
        };
    }, [intervalMs]);
    return now;
}
