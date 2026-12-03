// Pages can't send headers, so this worker adds the two that make the editor cross-origin isolated, the dev server's
// own (vite.ts), to everything it serves.

globalThis.addEventListener("install", function() {
	globalThis.skipWaiting();
});

globalThis.addEventListener("activate", function(event) {
	event.waitUntil(globalThis.clients.claim());
});

globalThis.addEventListener("fetch", function(event) {
	event.respondWith(fetch(event.request).then(function(response) {
		const headers = new Headers(response.headers);

		headers.set("Cross-Origin-Opener-Policy", "same-origin");
		headers.set("Cross-Origin-Embedder-Policy", "require-corp");

		return new Response(response.body, { "status": response.status, "statusText": response.statusText, "headers": headers });
	}));
});
