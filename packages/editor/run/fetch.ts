import { isEntry } from "@brianjenkins94/util/env";

// A run's Request and Response keep every header they're given, as Node's do. A browser's drop what a page may not
// set, Cookie and Origin on a request and Set-Cookie on a response, so a Worker's cookies would never reach its own
// test, which builds both in the same realm and sends nothing.

const { "Request": HostRequest, "Response": HostResponse } = globalThis;
const kept = new WeakMap<object, Headers>();

// Every header given, then what the browser added on its own, such as a body's Content-Type.
function keep(object: Request | Response, given: HeadersInit | undefined, added: Headers): void {
	const headers = new Headers(given);

	for (const [name, value] of added) {
		if (!headers.has(name)) {
			headers.set(name, value);
		}
	}

	kept.set(object, headers);
}

// A request whose body is a stream is sent as it's read (duplex: "half") without being told, as workerd's is: a Worker
// passing on a request's body never says so, where a browser's throws.
class Request extends HostRequest {
	public constructor(input: RequestInfo | URL, init?: RequestInit) {
		super(input, init?.body instanceof ReadableStream && !("duplex" in init)
			? { ...init, "duplex": "half" } as RequestInit
			: init);
		keep(this, init?.headers ?? (input instanceof HostRequest
			? input.headers
			: undefined), super.headers);
	}

	public override get headers(): Headers {
		return kept.get(this);
	}

	public override clone(): Request {
		return new Request(super.clone(), { "headers": this.headers });
	}
}

class Response extends HostResponse {
	public constructor(body?: BodyInit | null, init?: ResponseInit) {
		super(body, init);
		keep(this, init?.headers, super.headers);
	}

	public override get headers(): Headers {
		return kept.get(this);
	}

	public static override json(data: unknown, init?: ResponseInit): Response {
		const headers = new Headers(init?.headers);

		if (!headers.has("content-type")) {
			headers.set("content-type", "application/json");
		}

		return new Response(JSON.stringify(data), { ...init, "headers": headers });
	}

	public static override redirect(url: string | URL, status = 302): Response {
		return new Response(null, {
			"status": status,
			"headers": { "location": new URL(url).href }
		});
	}

	public override clone(): Response {
		return new Response(super.clone().body, {
			"status": this.status,
			"statusText": this.statusText,
			"headers": this.headers
		});
	}
}

export { Request, Response };

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// A request keeps its cookie and origin, and so does one made from it, or cloned.
	const request = new Request("http://127.0.0.1:8788/auth/email", {
		"method": "POST",
		"headers": { "cookie": "__Host-attempt=3f2a.9c1d", "origin": "https://editor.unusuallygood.dev" },
		"body": "address=someone%40example.com"
	});

	assert.equal(request.headers.get("cookie"), "__Host-attempt=3f2a.9c1d");
	assert.equal(request.clone().headers.get("cookie"), "__Host-attempt=3f2a.9c1d");
	assert.equal(await request.clone().text(), "address=someone%40example.com");
	assert.equal(new Request(request).headers.get("origin"), "https://editor.unusuallygood.dev");

	// A request made from a stream needs no duplex, as a Worker passing a body on gives none.
	const streamed = new Request("http://127.0.0.1:8788/github/git/octo/hello.git/git-upload-pack", {
		"method": "POST",
		"body": new Response("0032want 3f2a9c1d").body
	});

	assert.equal(await streamed.text(), "0032want 3f2a9c1d");

	// A response keeps what it sets, a body's own Content-Type included, through json, a redirect and a clone.
	const cookies = ["__Host-attempt=3f2a.9c1d; Path=/; Secure", "theme=dark"];
	const response = new Response("sent", {
		"headers": cookies.map((cookie): [string, string] => ["set-cookie", cookie])
	});

	assert.deepEqual(response.headers.getSetCookie(), cookies);
	assert.equal(response.headers.get("content-type"), "text/plain;charset=UTF-8");
	assert.deepEqual(response.clone().headers.getSetCookie(), cookies);
	assert.equal(await response.clone().text(), "sent");

	const json = Response.json({ "ok": true }, {
		"headers": { "set-cookie": "theme=dark" }
	});

	assert.equal(json.headers.get("set-cookie"), "theme=dark");
	assert.equal(Response.redirect("https://editor.unusuallygood.dev/", 303).headers.get("location"), "https://editor.unusuallygood.dev/");
}
