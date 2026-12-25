import type { Hub } from "@brianjenkins94/hub";
import type { SiteAnswer, SiteChunk, SiteRead, SiteRequest } from "../shared/site-fetch";
import { requestOnce, serving } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";
import { SITE_FETCH, SITE_READ } from "../shared/site-fetch";

// (what's read ahead of the program, so an answer it never reads is still let go)
const AHEAD = 8 * 1024 * 1024;
// (headers a browser won't send for a page)
const UNSENT = ["cookie", "origin", "referer"];
const NO_BODY = new Set([204, 205, 304]);
const NEARBY = /^(?:[^.]+|.+\.(?:local|localhost)|(?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01]))\..*)$/u;

function bodyOf(hub: Hub, stream: string): ReadableStream<Uint8Array> {
	const read = async (asked: Omit<SiteRead, "stream">) => await requestOnce(hub, SITE_READ, { "stream": stream, ...asked }, { "timeoutMs": Infinity }) as SiteChunk;

	return new ReadableStream<Uint8Array>({
		"pull": async function(controller) {
			const { done, chunk } = await read({});

			if (done) {
				controller.close();
			} else {
				controller.enqueue(chunk);
			}
		},
		"cancel": async function() {
			await read({ "cancel": true });
		}
	}, new ByteLengthQueuingStrategy({ "highWaterMark": AHEAD }));
}

// A fetch that gets what Node's would (F-79). A read goes from here first, as most sites a program reads let a page read
// them; the shell sends what they don't, through the API. What isn't a read goes that way at once: a site that got one from
// here and wouldn't let its answer be read would get it twice. Where the shell can't send it, it goes from here as it can.
export function anySite(hub: Hub, direct: typeof fetch): typeof fetch {
	const unreadable = new Set<string>();
	const fromHere = async (request: Request): Promise<{ "response": Response } | { "error": unknown }> => direct(request).then((response) => ({ "response": response }), (error: unknown) => ({ "error": error }));

	async function askShell(request: Request): Promise<SiteAnswer> {
		if (!serving(hub, SITE_FETCH)) {
			return { "refused": "nothing here can send it another way" };
		}

		const body = new Uint8Array(await request.arrayBuffer());

		return await requestOnce(hub, SITE_FETCH, {
			"url": request.url,
			"method": request.method,
			"headers": [...request.headers],
			...body.length === 0
				? {}
				: { "body": body }
		} satisfies SiteRequest, { "timeoutMs": Infinity, "signal": request.signal }) as SiteAnswer;
	}

	return async function(input, init) {
		const request = new Request(input, init);
		const { hostname, origin, protocol } = new URL(request.url);

		if ((protocol !== "http:" && protocol !== "https:") || hostname.startsWith("[") || NEARBY.test(hostname)) {
			return direct(request);
		}

		const reads = request.method === "GET" || request.method === "HEAD";
		const again = request.clone();
		let first: Awaited<ReturnType<typeof fromHere>> | undefined;

		if (reads && !unreadable.has(origin) && !UNSENT.some((name) => request.headers.has(name))) {
			first = await fromHere(request);

			// (a redirect the program asked to see is one a page isn't shown)
			if ("response" in first && first.response.type !== "opaqueredirect") {
				return first.response;
			}

			if ("error" in first && again.signal.aborted) {
				throw first.error;
			}
		}

		const answer = await askShell(again.clone());

		if ("failed" in answer) {
			throw new TypeError("fetch failed", { "cause": new Error(`${origin} can't be reached: ${answer.failed}`) });
		}

		if ("refused" in answer) {
			first ??= await fromHere(again);

			if ("response" in first) {
				return first.response;
			}

			throw new TypeError("fetch failed", { "cause": new Error(`${origin} can't be reached from here, or doesn't let a page read its answer: ${answer.refused}`, { "cause": first.error }) });
		}

		if (reads) {
			unreadable.add(origin);
		}

		const { status, statusText, headers, stream } = answer;
		const response = new Response(stream === undefined || NO_BODY.has(status)
			? null
			: bodyOf(hub, stream), {
			"status": status,
			"statusText": statusText,
			"headers": headers
		});

		return Object.defineProperty(response, "url", { "configurable": true, "value": request.url });
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createHub, serve } = await import("@brianjenkins94/hub");
	const hub = createHub({ "id": "test" });
	const direct: string[] = [];
	const sent: SiteRequest[] = [];
	let answer: SiteAnswer = { "status": 200, "statusText": "OK", "headers": [["set-cookie", "a=1"], ["set-cookie", "b=2"]], "stream": "1" };
	const chunks = ["short ", "and stout"].map((text) => new TextEncoder().encode(text));

	const reach = anySite(hub, async function(input) {
		const { method, url } = input as Request;

		direct.push(`${method} ${url}`);

		return url.startsWith("https://open.example/") || method === "PUT"
			? Promise.resolve(new Response("open"))
			: Promise.reject(new TypeError("Failed to fetch"));
	});

	// Where nothing can send it another way, it goes from here, and what fails says why.
	await assert.rejects(reach("https://closed.example/"), (error: Error) => /^https:\/\/closed\.example can't be reached from here/u.test((error.cause as Error).message));
	assert.deepEqual(direct.splice(0), ["GET https://closed.example/"]);

	serve(hub, SITE_FETCH, (asked) => {
		sent.push(asked as SiteRequest);

		return answer;
	});
	serve(hub, SITE_READ, () => (chunks.length === 0
		? { "done": true }
		: { "done": false, "chunk": chunks.shift() }));

	// A read a page may make goes from here, and one it may not is the shell's to send, at once the next time.
	assert.equal(await (await reach("https://open.example/a")).text(), "open");
	assert.deepEqual([direct.splice(0), sent.length], [["GET https://open.example/a"], 0]);

	const response = await reach("https://closed.example/b");

	assert.equal(await response.text(), "short and stout");
	assert.equal(response.url, "https://closed.example/b");
	await reach("https://closed.example/c");
	assert.deepEqual(direct.splice(0), ["GET https://closed.example/b"]);
	assert.deepEqual(sent.splice(0).map(({ url }) => url), ["https://closed.example/b", "https://closed.example/c"]);

	// What isn't a read is never sent twice: by the shell, or from here where the shell didn't.
	await reach("https://open.example/a", { "method": "POST", "headers": { "x-by": "ann" }, "body": "said" });
	assert.deepEqual(direct.splice(0), []);
	assert.deepEqual(sent.splice(0).map(({ method, headers, body }) => [method, headers.find(([name]) => name === "x-by")?.[1], new TextDecoder().decode(body)]), [["POST", "ann", "said"]]);

	answer = { "failed": "it hung up" };
	await assert.rejects(reach("https://open.example/a", { "method": "PUT" }), (error: Error) => /it hung up/u.test((error.cause as Error).message));
	assert.deepEqual(direct.splice(0), []);

	answer = { "refused": "signed out" };
	assert.equal(await (await reach("https://open.example/a", { "method": "PUT" })).text(), "open");
	assert.deepEqual(direct.splice(0), ["PUT https://open.example/a"]);

	// A machine near this one is never the API's to reach.
	sent.length = 0;
	await assert.rejects(reach("http://192.168.1.20/", { "method": "POST" }), /Failed to fetch/u);
	await assert.rejects(reach("http://nas/"), /Failed to fetch/u);
	assert.deepEqual(sent, []);
}
