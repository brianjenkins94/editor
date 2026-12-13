import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";

const notifications: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 5000,
		"tool": defineTool({
			"name": "notifications_list",
			"config": {
				"description": "What the notification center holds, newest first, as a person reads it there (the bell in the status bar): [{ severity (info, warning or error), message, source?, actions (its buttons' labels) }]. It reads them; it doesn't answer them.",
				"inputSchema": {}
			},
			"handler": async (_, { signal }) => ok(request("notifications.list", {}, signal))
		})
	}
];

export default notifications;
