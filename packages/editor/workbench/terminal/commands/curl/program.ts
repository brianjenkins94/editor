// What `curl` runs, as `node` runs a program (curl.ts): its options, parsed, are its one argument.
// eslint-disable-next-line ts/no-restricted-imports -- a program's own fs: it runs in any workspace, where util/fs isn't, and writes a body's raw bytes
import * as fs from "node:fs";
import * as path from "node:path";

const asked = JSON.parse(process.argv[2]);

class Failed extends Error {
	public readonly code: number;

	public constructor(code: number, message: string) {
		super(message);
		this.code = code;
	}
}

function contentOf(given: string, whole: boolean): Uint8Array {
	const read = given === "@-"
		? fs.readFileSync(0)
		: fs.readFileSync(given.slice(1));

	return whole
		? read
		: new TextEncoder().encode(new TextDecoder().decode(read).replaceAll(/[\r\n]/gu, ""));
}

// (-d's parts are joined by &, as a form's are)
function bodyOf(): Uint8Array | undefined {
	const parts = [
		...asked.data.map((given: string) => ({
			"given": given,
			"file": given.startsWith("@"),
			"whole": false
		})),
		...asked.dataRaw.map((given: string) => ({ "given": given, "file": false, "whole": true })),
		...asked.dataBinary.map((given: string) => ({
			"given": given,
			"file": given.startsWith("@"),
			"whole": true
		})),
		...asked.json === ""
			? []
			: [
					{
						"given": asked.json,
						"file": asked.json.startsWith("@"),
						"whole": true
					}
				]
	].map(({ given, file, whole }) => (file
		? contentOf(given, whole)
		: new TextEncoder().encode(given)));

	return parts.length === 0
		? undefined
		: Uint8Array.from(parts.flatMap((part, index) => (index === 0
				? [...part]
				: [38, ...part])));
}

function headersOf(body: Uint8Array | undefined): Headers {
	const headers = new Headers({
		"accept": "*/*",
		...body === undefined
			? {}
			: {
					"content-type": asked.json === ""
						? "application/x-www-form-urlencoded"
						: "application/json"
				},
		...asked.user === ""
			? {}
			: { "authorization": "Basic " + btoa(asked.user) },
		...asked.userAgent === ""
			? {}
			: { "user-agent": asked.userAgent }
	});

	for (const header of asked.header) {
		headers.set(header.slice(0, header.indexOf(":")).trim(), header.slice(header.indexOf(":") + 1).trim());
	}

	return headers;
}

async function ask(url: URL, body: Uint8Array | undefined): Promise<Response> {
	const method = asked.request || (asked.head
		? "HEAD"
		: body === undefined
			? "GET"
			: "POST");

	try {
		return await fetch(url, {
			"method": method,
			"headers": headersOf(body),
			"redirect": asked.location
				? "follow"
				: "manual",
			...body === undefined
				? {}
				: { "body": body as BodyInit },
			...asked.maxTime > 0
				? {
						"signal": AbortSignal.timeout(asked.maxTime * 1000)
					}
				: {}
		});
	} catch (error) {
		if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
			throw new Failed(28, `Operation timed out after ${String(asked.maxTime * 1000)} milliseconds`);
		}

		const cause = error instanceof Error && error["cause"] instanceof Error
			? error["cause"].message
			: String(error instanceof Error
					? error.message
					: error);

		throw new Failed(7, `Failed to connect to ${url.hostname} port ${url.port || (url.protocol === "https:"
			? "443"
			: "80")}: ${cause}`);
	}
}

async function fetched(given: string): Promise<void> {
	const url = new URL(/^\w+:\/\//u.test(given)
		? given
		: "http://" + given);
	const body = bodyOf();
	const started = performance.now();
	let response: Response | undefined;

	for (let tried = 0; response === undefined; tried += 1) {
		try {
			const answered = await ask(url, body);

			if (tried >= asked.retry || ![408, 429, 500, 502, 503, 504].includes(answered.status)) {
				response = answered;
			}
		} catch (error) {
			if (tried >= asked.retry || !(error instanceof Failed) || (error.code === 7 && !asked.retryConnrefused)) {
				throw error;
			}
		}

		if (response === undefined) {
			await new Promise((resolve) => { setTimeout(resolve, asked.retryDelay * 1000); });
		}
	}

	if (response.type === "opaqueredirect") {
		throw new Failed(47, `${url.href} answers with a redirect, and a browser doesn't say where to: -L follows it`);
	}

	const failed = asked.fail && response.status >= 400;
	const bytes = asked.head
		? new Uint8Array()
		: new Uint8Array(await response.arrayBuffer());
	const headers = `HTTP/1.1 ${String(response.status)} ${response.statusText}\r\n${[...response.headers].map(([name, value]) => `${name}: ${value}\r\n`).join("")}\r\n`;
	const output = asked.remoteName
		? path.posix.basename(url.pathname)
		: asked.output;

	if (asked.dumpHeader !== "" && asked.dumpHeader !== "-") {
		fs.writeFileSync(asked.dumpHeader, headers);
	}

	const shown = asked.dumpHeader === "-" || (!failed && (asked.head || asked.include))
		? [
				new TextEncoder().encode(headers)
			]
		: [];

	if (!failed) {
		shown.push(bytes);
	}

	for (const part of shown) {
		if (output === "" || output === "-") {
			process.stdout.write(part);
		} else if (output !== "/dev/null") {
			fs[part === shown[0]
				? "writeFileSync"
				: "appendFileSync"](output, part);
		}
	}

	const facts: Record<string, string> = {
		"http_code": String(response.status),
		"response_code": String(response.status),
		"content_type": response.headers.get("content-type") ?? "",
		"size_download": String(bytes.length),
		"time_total": ((performance.now() - started) / 1000).toFixed(6),
		"url_effective": response.url || url.href,
		"method": asked.request
	};

	process.stdout.write(asked.writeOut.replaceAll(/%\{(\w+)\}|\\([nrt])/gu, (_: string, fact: string | undefined, escape: string) => (fact === undefined
		? { "n": "\n", "r": "\r", "t": "\t" }[escape]
		: facts[fact] ?? "")));

	if (failed) {
		throw new Failed(22, `The requested URL returned error: ${String(response.status)}`);
	}
}

for (const each of asked.urls) {
	try {
		await fetched(each);
	} catch (error) {
		if (!asked.silent || asked.showError) {
			process.stderr.write(`curl: (${String(error instanceof Failed
				? error.code
				: 1)}) ${error instanceof Error
				? error.message
				: String(error)}\n`);
		}

		// (%{http_code} is 000 where nothing answered)
		if (error instanceof Failed && error.code !== 22) {
			process.stdout.write(asked.writeOut.replaceAll(/%\{(?:http|response)_code\}/gu, "000").replaceAll(/%\{\w+\}/gu, "").replaceAll("\\n", "\n"));
		}

		process.exitCode = error instanceof Failed
			? error.code
			: 1;
	}
}
