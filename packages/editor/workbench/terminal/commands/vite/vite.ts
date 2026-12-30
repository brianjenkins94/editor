import type { ResolvedCommandContext } from "just-bash/browser";
import type { NodeRunner } from "../../../programs/node-runner";
import type { CommandHost, CommandResult, Handler } from "../../catalog";
import { fromPackage } from "../npm/npm";

const BASE_PORT = 5173;
const inUse = new Set<number>();

function allocate(): number {
	let port = BASE_PORT;

	while (inUse.has(port)) {
		port += 1;
	}

	inUse.add(port);

	return port;
}

function stamp(): string {
	return new Date().toLocaleTimeString("en-US", { "hour12": false });
}

// A folder served as `name`'s service, until it's stopped or its last window closes.
export async function serveUntilStopped({ runner, writeLive, origin }: CommandHost, ctx: ResolvedCommandContext, name: string, root: string, options?: Parameters<NodeRunner["startDevServer"]>[2]): Promise<CommandResult> {
	const serving = runner.runs.runningService((run) => run.cwd === root);

	if (serving !== undefined) {
		const where = "terminal" in serving.origin
			? ` in terminal ${String(serving.origin.terminal)}`
			: "";

		const on = serving.port === undefined
			? ""
			: ` on :${String(serving.port)}`;

		return { "stdout": "", "stderr": `${name}: ${root} is already being served${on}${where}\n`, "exitCode": 1 };
	}

	const port = allocate();
	const event = Object.fromEntries(ctx.env)["npm_lifecycle_event"] ?? ctx.exportedEnv?.["npm_lifecycle_event"];
	let stop = (): void => { /* set once it's blocking */ };
	let restarting = false;
	const run = runner.runs.start({
		"title": event === undefined
			? name
			: `npm run ${event}`,
		"kind": "service",
		"cwd": root,
		"origin": origin,
		"port": port,
		"entry": root,
		"runtime": "preview"
	}, () => {
		stop();
	}, () => {
		void restart();
	});
	const say = (text: string): void => {
		writeLive("out", text);
		run.say(text);
	};

	const start = async (): Promise<void> => {
		say(`\n  VITE  dev server ready, in the browser, on ${root}\n\n  Local:  ${await runner.startDevServer(port, root, options)}\n\n`);
		run.update({ "served": true });
	};

	const restart = async (): Promise<void> => {
		restarting = true;
		say(`  ${stamp()} [vite] restarting\n`);
		await runner.stopDevServer(port);
		await start().catch((error: unknown) => {
			say(`vite: ${error instanceof Error
				? error.message
				: String(error)}\n`);
			stop();
		});
		restarting = false;
	};

	try {
		await start();
	} catch (error) {
		inUse.delete(port);
		run.end(1, false);

		const message = error instanceof Error
			? error.message
			: String(error);

		return { "stdout": "", "stderr": `${name}: ${message}\n`, "exitCode": 1 };
	}

	const off = runner.onDevServerUpdate(port, (message) => {
		const update = message as { "type"?: string; "path"?: string; "message"?: string };

		say(`  ${stamp()} [vite] ${update.type === "error"
			? `error ${update.message}`
			: `${update.type === "full-reload"
				? "page reload"
				: "hmr update"} ${update.path ?? ""}`}\n`);
	});

	let offClosed = (): void => { /* set once it's blocking */ };

	await new Promise<void>((resolve) => {
		if (ctx.signal?.aborted === true) {
			resolve();

			return;
		}

		ctx.signal?.addEventListener("abort", () => {
			resolve();
		}, { "once": true });
		stop = resolve;
		offClosed = runner.onDevServerClosed(port, () => {
			if (!restarting) {
				resolve();
			}
		});
	});

	off();
	offClosed();
	await runner.stopDevServer(port);
	inUse.delete(port);
	say("\n  vite: dev server stopped\n");
	run.end(130, true);

	return { "stdout": "", "stderr": "", "exitCode": 130 };
}

export function create(host: CommandHost): Handler {
	return async function(config, ctx) {
		const args = config.get("args") as string[];

		// (the editor's own only serves the folder it's in: F-238)
		return args.length > 0
			? fromPackage("vite", host.session, "vite", args, ctx)
			: serveUntilStopped(host, ctx, "vite", ctx.cwd);
	};
}
