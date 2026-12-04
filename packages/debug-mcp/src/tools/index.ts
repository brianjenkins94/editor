/** debug-mcp's own tools, by family — registered in this order, before any page's (mcp.ts). */
import agent from "./agent";
import architecture from "./architecture";
import logs from "./logs";
import metrics from "./metrics";
import payloads from "./payloads";
import spans from "./spans";
import tabs from "./tabs";
import tree from "./tree";

export const FAMILIES = [logs, spans, tree, architecture, metrics, payloads, tabs, agent];
