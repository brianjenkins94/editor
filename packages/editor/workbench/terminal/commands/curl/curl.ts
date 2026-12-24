import type { CommandHost, Handler } from "../../catalog";
import program from "./program.ts?raw";

const PROGRAM = "/workspace/.silo/local/curl.ts";

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

// curl is a program, run as `node` runs one (D-13): what it reaches is decided as any program's fetch is (F-58), and a
// server running here answers it.
export function create(_host: CommandHost): Handler {
	return async (config, ctx) => {
		const asked = config.getProperties() as { "urls": string[] };

		if (asked.urls.length === 0) {
			return { "stdout": "", "stderr": "curl: (2) no URL specified\n", "exitCode": 2 };
		}

		await ctx.fs.mkdir(PROGRAM.slice(0, PROGRAM.lastIndexOf("/")), { "recursive": true });
		await ctx.fs.writeFile(PROGRAM, program);

		const { stdout, stderr, exitCode } = await ctx.exec(`node ${PROGRAM} ${quoted(JSON.stringify(asked))}`, {
			"cwd": ctx.cwd,
			...ctx.signal === undefined
				? {}
				: { "signal": ctx.signal },
			...ctx.stdinProvided === true
				? {
						"stdin": String(ctx.stdin)
					}
				: {}
		});

		return { "stdout": stdout, "stderr": stderr, "exitCode": exitCode };
	};
}
