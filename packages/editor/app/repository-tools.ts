import type { Hub } from "@brianjenkins94/hub";
import type { PageTool, PageToolSet, PageToolSpec } from "@brianjenkins94/observability";
import type { Logger } from "@brianjenkins94/util/logger";
import { createRpcClient } from "@brianjenkins94/hub";
import { REPOSITORY_TOOL_CALL, REPOSITORY_TOOLS, REPOSITORY_TOOLS_CHANGED } from "../shared/repository-tools";

const RESPONDER_MS = 3000;
// (a call may stop at a write the person hasn't decided, and waits there for them: F-58)
const CALL_MS = 300_000;

// The repository's own tools (F-139), served beside the editor's in `set` and kept in step with it. One named as the
// editor's, in `taken`, is refused, so a repository can't take over theirs.
export function followRepositoryTools(hub: Hub, set: PageToolSet, taken: Set<string>, log: Logger): void {
	const rpc = createRpcClient(hub);
	let served = "[]";
	let withdraw: (() => void) | undefined;

	function toolOf({ name, description, inputSchema }: PageToolSpec): PageTool {
		const call = (step: boolean): PageTool["handler"] => (args, { signal, progress }) => rpc.request(REPOSITORY_TOOL_CALL, { "name": name, "args": args, "step": step }, {
			"timeoutMs": Infinity,
			"waitForResponderMs": RESPONDER_MS,
			"signal": signal,
			"onProgress": progress
		});

		return {
			"name": name,
			"description": description,
			"inputSchema": inputSchema,
			"timeoutMs": CALL_MS,
			"handler": call(false),
			"step": call(true)
		};
	}

	async function refresh(): Promise<void> {
		const specs = await rpc.request(REPOSITORY_TOOLS, undefined, { "waitForResponderMs": RESPONDER_MS }) as PageToolSpec[];
		const ours = specs.filter(function({ name }) {
			if (taken.has(name)) {
				log.warn("a repository's tool has a name the editor's own has, so it isn't served", { "tool": name });
			}

			return !taken.has(name);
		});
		const now = JSON.stringify(ours);

		if (now !== served) {
			served = now;
			withdraw?.();
			withdraw = ours.length === 0
				? undefined
				: set.add(ours.map(toolOf));
		}
	}

	hub.subscribe(REPOSITORY_TOOLS_CHANGED, function() {
		refresh().catch(function(error: unknown) {
			log.warn("the repository's tools couldn't be read", {
				"error": String(error)
			});
		});
	});
}
