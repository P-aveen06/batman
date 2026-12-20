import { SHIPPER_VERSION, runShipper } from "../../harness/agents/shipper.js";
import { reportCli } from "../report-run.js";
import { scoreShipper } from "./scoring.js";

await reportCli({ url: import.meta.url, version: SHIPPER_VERSION, run: runShipper, score: scoreShipper });
