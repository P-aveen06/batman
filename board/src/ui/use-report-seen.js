import { useEffect } from "react";
import { markSeen } from "./morning.js";

// Reading the report counts as seeing it, so the pop-up doesn't come up afterwards. `until` is null when there is nothing to mark.
export function useReportSeen(until) {
    useEffect(() => {
        if (until) markSeen(new Date(), until);
    }, [until]);
}
